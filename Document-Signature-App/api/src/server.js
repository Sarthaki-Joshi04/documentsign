import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const storage = path.join(root, "storage");
const uploads = path.join(storage, "uploads");
const dbFile = path.join(storage, "database.json");
const jwtSecret = process.env.JWT_SECRET || "local-document-signature-secret";
const app = express();
const port = Number(process.env.PORT || 8081);

const emptyDb = { users: [], documents: [], signatures: [], audit: [] };

app.use(cors({ origin: ["http://localhost:5174", "http://127.0.0.1:5174"], credentials: true }));
app.use(express.json({ limit: "25mb" }));
app.use("/uploads", express.static(uploads));

await ensureStore();

app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "document-signature-api" }));

app.post("/api/auth/register", async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) return fail(res, 400, "Name, email, and password are required.");
  const db = await readDb();
  if (db.users.some((user) => user.email === email.toLowerCase())) return fail(res, 409, "Email already exists.");
  const user = { id: id("usr"), name, email: email.toLowerCase(), passwordHash: hashPassword(password), createdAt: now() };
  db.users.push(user);
  await writeDb(db);
  res.status(201).json(sessionFor(user));
});

app.post("/api/auth/login", async (req, res) => {
  const db = await readDb();
  const user = db.users.find((item) => item.email === String(req.body.email || "").toLowerCase());
  if (!user || !verifyPassword(req.body.password || "", user.passwordHash)) return fail(res, 401, "Invalid email or password.");
  res.json(sessionFor(user));
});

app.get("/api/docs", auth, async (req, res) => {
  const db = await readDb();
  const documents = db.documents
    .filter((doc) => doc.ownerId === req.user.id)
    .map((doc) => ({ ...doc, signatures: db.signatures.filter((sig) => sig.documentId === doc.id) }));
  res.json({ documents });
});

app.post("/api/docs/upload", auth, async (req, res) => {
  const { name, fileName, fileData } = req.body;
  if (!fileName || !fileData) return fail(res, 400, "A PDF upload is required.");
  const documentId = id("doc");
  const storedName = `${documentId}-${fileName.replace(/[^a-z0-9_.-]/gi, "_")}`;
  const base64 = fileData.replace(/^data:application\/pdf;base64,/, "");
  await fs.writeFile(path.join(uploads, storedName), Buffer.from(base64, "base64"));
  const db = await readDb();
  const document = { id: documentId, ownerId: req.user.id, name: name || fileName, fileName, storedName, status: "draft", createdAt: now(), updatedAt: now() };
  db.documents.unshift(document);
  db.audit.unshift(audit(documentId, req.user.id, "uploaded", `Uploaded ${fileName}`, req));
  await writeDb(db);
  res.status(201).json({ document });
});

app.get("/api/docs/:id", auth, async (req, res) => {
  const db = await readDb();
  const document = db.documents.find((doc) => doc.id === req.params.id && doc.ownerId === req.user.id);
  if (!document) return fail(res, 404, "Document not found.");
  res.json({
    document,
    fileUrl: `/uploads/${document.storedName}`,
    signatures: db.signatures.filter((sig) => sig.documentId === document.id),
    audit: db.audit.filter((log) => log.documentId === document.id),
  });
});

app.post("/api/signatures", auth, async (req, res) => {
  const db = await readDb();
  const document = db.documents.find((doc) => doc.id === req.body.documentId && doc.ownerId === req.user.id);
  if (!document) return fail(res, 404, "Document not found.");
  const signature = {
    id: id("sig"),
    documentId: document.id,
    signerName: req.body.signerName || "External Signer",
    signerEmail: req.body.signerEmail || "",
    page: Number(req.body.page || 1),
    x: Number(req.body.x || 50),
    y: Number(req.body.y || 50),
    status: "pending",
    token: crypto.randomBytes(24).toString("hex"),
    signedAt: null,
    rejectedAt: null,
    reason: "",
    createdAt: now(),
  };
  db.signatures.unshift(signature);
  document.status = "pending";
  document.updatedAt = now();
  db.audit.unshift(audit(document.id, req.user.id, "signature_requested", `Requested ${signature.signerEmail || signature.signerName}`, req));
  await writeDb(db);
  res.status(201).json({ signature, signingUrl: `/sign/${signature.token}` });
});

app.get("/api/signatures/public/:token", async (req, res) => {
  const db = await readDb();
  const signature = db.signatures.find((sig) => sig.token === req.params.token);
  if (!signature) return fail(res, 404, "Signing request not found.");
  const document = db.documents.find((doc) => doc.id === signature.documentId);
  res.json({ signature, document: publicDoc(document), fileUrl: `/uploads/${document.storedName}` });
});

app.post("/api/signatures/public/:token/sign", async (req, res) => completePublicSignature(req, res, "signed"));
app.post("/api/signatures/public/:token/reject", async (req, res) => completePublicSignature(req, res, "rejected"));

app.post("/api/signatures/finalize", auth, async (req, res) => {
  const db = await readDb();
  const document = db.documents.find((doc) => doc.id === req.body.documentId && doc.ownerId === req.user.id);
  if (!document) return fail(res, 404, "Document not found.");
  const signatures = db.signatures.filter((sig) => sig.documentId === document.id);
  const logs = db.audit.filter((item) => item.documentId === document.id);
  const certificateName = `${document.id}-completion-certificate.txt`;
  await fs.writeFile(path.join(uploads, certificateName), buildCertificate(document, signatures, logs));
  document.certificateName = certificateName;
  document.finalizedAt = now();
  db.audit.unshift(audit(document.id, req.user.id, "finalized", "Generated completion certificate", req));
  await writeDb(db);
  res.json({ document, certificateUrl: `/uploads/${certificateName}` });
});

async function completePublicSignature(req, res, status) {
  const db = await readDb();
  const signature = db.signatures.find((sig) => sig.token === req.params.token);
  if (!signature) return fail(res, 404, "Signing request not found.");
  if (signature.status !== "pending") return fail(res, 409, "This signing request is already complete.");
  const document = db.documents.find((doc) => doc.id === signature.documentId);
  signature.status = status;
  signature.signerName = req.body.signerName || signature.signerName;
  signature.reason = req.body.reason || "";
  signature[status === "signed" ? "signedAt" : "rejectedAt"] = now();
  document.status = status === "rejected" ? "rejected" : db.signatures.filter((sig) => sig.documentId === document.id).every((sig) => sig.status === "signed") ? "signed" : "pending";
  document.updatedAt = now();
  db.audit.unshift(audit(document.id, "public-signer", status, status === "signed" ? `${signature.signerName} signed` : signature.reason, req));
  await writeDb(db);
  res.json({ signature, document: publicDoc(document) });
}

async function auth(req, res, next) {
  const payload = verifyToken(req.get("authorization")?.replace(/^Bearer\s+/i, ""));
  if (!payload) return fail(res, 401, "A valid access token is required.");
  const db = await readDb();
  const user = db.users.find((item) => item.id === payload.userId);
  if (!user) return fail(res, 401, "User not found.");
  req.user = { id: user.id, name: user.name, email: user.email };
  next();
}

function sessionFor(user) {
  return { accessToken: signToken({ userId: user.id, exp: Date.now() + 43_200_000 }), user: { id: user.id, name: user.name, email: user.email } };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  return hashPassword(password, salt) === `${salt}:${hash}`;
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", jwtSecret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

function verifyToken(token) {
  const [body, sig] = String(token || "").split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", jwtSecret).update(body).digest("base64url");
  if (sig !== expected) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  return payload.exp < Date.now() ? null : payload;
}

async function ensureStore() {
  await fs.mkdir(uploads, { recursive: true });
  try {
    await fs.access(dbFile);
  } catch {
    await fs.writeFile(dbFile, JSON.stringify(emptyDb, null, 2));
  }
}

async function readDb() {
  await ensureStore();
  return JSON.parse(await fs.readFile(dbFile, "utf8"));
}

async function writeDb(db) {
  await fs.writeFile(dbFile, JSON.stringify(db, null, 2));
}

function audit(documentId, actorId, action, detail, req) {
  return { id: id("aud"), documentId, actorId, action, detail, ip: req.ip, userAgent: req.get("user-agent") || "unknown", createdAt: now() };
}

function buildCertificate(document, signatures, logs) {
  return [
    `Completion certificate: ${document.name}`,
    `Status: ${document.status}`,
    `Generated: ${now()}`,
    "",
    "Signatures:",
    ...signatures.map((sig) => `- ${sig.signerName} ${sig.signerEmail} ${sig.status} page=${sig.page} x=${sig.x}% y=${sig.y}% at=${sig.signedAt || sig.rejectedAt || "pending"}`),
    "",
    "Audit trail:",
    ...logs.map((log) => `- ${log.createdAt} ${log.action}: ${log.detail} ip=${log.ip}`),
  ].join("\n");
}

function publicDoc(document) {
  return { id: document.id, name: document.name, status: document.status };
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function now() {
  return new Date().toISOString();
}

function fail(res, status, message) {
  return res.status(status).json({ error: { message } });
}

app.listen(port, () => console.log(`Document signature API running on http://localhost:${port}`));
