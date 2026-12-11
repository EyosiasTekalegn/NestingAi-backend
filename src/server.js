import express from "express";
import helmet from "helmet";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const app = express();
const port = Number(process.env.PORT || 10000);
const enginePath = process.env.NESTBOLT_BIN || "nestbolt";
const allowedOrigins = (process.env.FRONTEND_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseAnonKey
  ? createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;
// Keep a single expensive server-side nesting job per user on this instance.
const activeUsers = new Set();

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    // Non-browser clients (health checks, CLI tools) may omit Origin.
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed by FRONTEND_ORIGINS."));
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
  maxAge: 600
}));
app.use(express.json({ limit: "20mb" }));

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "nesting-ai-backend",
    engine: enginePath,
    supabaseConfigured: Boolean(supabase),
    timestamp: new Date().toISOString()
  });
});

async function requireUser(req, res, next) {
  if (!supabase) {
    return res.status(503).json({ error: "Backend authentication is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY." });
  }
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return res.status(401).json({ error: "A Supabase access token is required." });
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return res.status(401).json({ error: "Your session is invalid or expired. Sign in again." });
    req.user = data.user;
    // Forward the verified user's JWT so Supabase RLS evaluates requests as that user.
    req.supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { persistSession: false, autoRefreshToken: false }
    });
    next();
  } catch {
    return res.status(401).json({ error: "Unable to verify your session." });
  }
}

function runEngine(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(enginePath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Nesting exceeded the server processing limit. Try a shorter search budget or use browser nesting."));
    }, timeoutMs);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `Nesting engine exited with code ${code}`).slice(-5000)));
    });
  });
}

app.post("/api/nest", requireUser, async (req, res) => {
  const { library, request, seconds = 30, seed = 1, repeatable = false } = req.body || {};
  if (!library || !Array.isArray(library.parts) || !request || !Array.isArray(request.parts) || !Array.isArray(request.sheets)) {
    return res.status(400).json({ error: "Provide a valid imported library and nesting request." });
  }
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 300) {
    return res.status(400).json({ error: "seconds must be between 1 and 300." });
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    return res.status(400).json({ error: "seed must be an unsigned 32-bit integer." });
  }

  if (typeof repeatable !== "boolean") {
    return res.status(400).json({ error: "repeatable must be true or false." });
  }
  if (activeUsers.has(req.user.id)) {
    return res.status(429).json({ error: "A nesting job is already running for your account. Wait for it to finish before starting another." });
  }

  activeUsers.add(req.user.id);
  const jobId = randomUUID();
  let workDir;
  try {
    workDir = await mkdtemp(path.join(tmpdir(), "nesting-ai-"));
    const outputDir = path.join(workDir, "output");
    await import("node:fs/promises").then(fs => fs.mkdir(outputDir));
    const libraryPath = path.join(workDir, "library.json");
    const requestPath = path.join(workDir, "request.json");
    await Promise.all([
      writeFile(libraryPath, JSON.stringify(library)),
      writeFile(requestPath, JSON.stringify(request))
    ]);

    await runEngine([
      "nest",
      "--library", libraryPath,
      "--request", requestPath,
      "--out-dir", outputDir,
      "--seconds", String(seconds),
      "--seed", String(seed),
      ...(repeatable ? ["--repeatable"] : [])
    ], (seconds + 45) * 1000);

    const [layoutText, reportText, names] = await Promise.all([
      readFile(path.join(outputDir, "layout.json"), "utf8"),
      readFile(path.join(outputDir, "report.json"), "utf8"),
      readdir(outputDir)
    ]);
    const layout = JSON.parse(layoutText);
    const report = JSON.parse(reportText);
    if (report?.validation?.valid !== true) {
      return res.status(422).json({ error: "The engine did not produce a valid layout.", report });
    }

    const exports = [];
    for (const name of names.filter(n => /\.(svg|dxf)$/i.test(n))) {
      const bytes = await readFile(path.join(outputDir, name));
      exports.push({ name, contentType: name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "application/dxf", base64: bytes.toString("base64") });
    }

    const { data: saved, error: saveError } = await req.supabase
      .from("nesting_jobs")
      .insert({
        id: jobId,
        user_id: req.user.id,
        status: "completed",
        seconds,
        seed,
        repeatable,
        request,
        layout,
        report
      })
      .select("id, status, created_at")
      .single();

    if (saveError) {
      return res.status(500).json({ error: "Nesting completed, but saving its history failed. Apply the supplied Supabase SQL migration and try again.", details: saveError.message });
    }

    return res.json({ job: saved, layout, report, exports });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected nesting error.";
    return res.status(500).json({ error: message });
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
    activeUsers.delete(req.user.id);
  }
});

app.get("/api/jobs/:id", requireUser, async (req, res) => {
  const { data, error } = await req.supabase
    .from("nesting_jobs")
    .select("id, status, seconds, seed, repeatable, request, layout, report, created_at")
    .eq("id", req.params.id)
    .eq("user_id", req.user.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: "Nesting job not found." });
  return res.json({ job: data });
});

app.use((error, _req, res, _next) => {
  if (error?.type === "entity.too.large") return res.status(413).json({ error: "Request is too large. Use browser nesting for large imported libraries." });
  if (error?.type === "entity.parse.failed") return res.status(400).json({ error: "Request body must contain valid JSON." });
  if (error?.message === "Origin is not allowed by FRONTEND_ORIGINS.") return res.status(403).json({ error: "This frontend origin is not allowed." });
  return res.status(500).json({ error: "Unexpected backend error." });
});

app.listen(port, "0.0.0.0", () => {
  console.log(`Nesting AI backend listening on ${port}`);
});
