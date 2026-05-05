import React, { useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import "./style.css";

const API = "http://localhost:8081";
const labels = { draft: "Draft", pending: "Pending", signed: "Signed", rejected: "Rejected" };

function App() {
  const signToken = location.pathname.match(/^\/sign\/([^/]+)/)?.[1];
  return signToken ? <Signer token={signToken} /> : <Dashboard />;
}

function Dashboard() {
  const [session, setSession] = useStored("docsign-session", null);
  const [mode, setMode] = useState("login");
  const [docs, setDocs] = useState([]);
  const [activeId, setActiveId] = useState("");
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState("");
  const active = docs.find((doc) => doc.id === activeId) || docs[0];
  const counts = useMemo(() => docs.reduce((acc, doc) => ({ ...acc, [doc.status]: (acc[doc.status] || 0) + 1 }), {}), [docs]);

  async function api(path, options = {}) {
    const response = await fetch(`${API}${path}`, {
      ...options,
      headers: { "Content-Type": "application/json", ...(session ? { Authorization: `Bearer ${session.accessToken}` } : {}), ...options.headers },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message || "Request failed");
    return data;
  }

  async function loadDocs() {
    if (!session) return;
    const data = await api("/api/docs");
    setDocs(data.documents);
    if (!activeId && data.documents[0]) setActiveId(data.documents[0].id);
  }

  async function loadDetail(id) {
    if (!id || !session) return;
    setDetail(await api(`/api/docs/${id}`));
  }

  useEffect(() => { loadDocs().catch((err) => setNotice(err.message)); }, [session?.accessToken]);
  useEffect(() => { loadDetail(active?.id).catch((err) => setNotice(err.message)); }, [active?.id, session?.accessToken]);

  async function auth(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(`${API}/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.get("name"), email: form.get("email"), password: form.get("password") }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message);
      setSession(data);
    } catch (err) {
      setNotice(err.message);
    }
  }

  async function upload(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get("pdf");
    const fileData = await readDataUrl(file);
    const data = await api("/api/docs/upload", { method: "POST", body: JSON.stringify({ name: form.get("name"), fileName: file.name, fileData }) });
    setActiveId(data.document.id);
    setNotice("PDF uploaded.");
    event.currentTarget.reset();
    await loadDocs();
  }

  async function requestSignature(event, position) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = await api("/api/signatures", {
      method: "POST",
      body: JSON.stringify({ documentId: active.id, signerName: form.get("signerName"), signerEmail: form.get("signerEmail"), page: 1, ...position }),
    });
    setNotice(`Signing link: ${location.origin}${data.signingUrl}`);
    await loadDocs();
    await loadDetail(active.id);
  }

  async function finalize() {
    const data = await api("/api/signatures/finalize", { method: "POST", body: JSON.stringify({ documentId: active.id }) });
    setNotice(`Completion certificate: ${API}${data.certificateUrl}`);
    await loadDetail(active.id);
  }

  if (!session) return <Auth mode={mode} notice={notice} onAuth={auth} onMode={setMode} />;

  return (
    <main className="shell">
      <aside className="sidebar">
        <div className="brand"><span>DS</span><div><strong>DocuSeal</strong><small>Signature workspace</small></div></div>
        <form className="panel stack" onSubmit={upload}>
          <h2>Upload PDF</h2>
          <label>Document name<input name="name" placeholder="Vendor agreement" /></label>
          <label>PDF file<input accept="application/pdf" name="pdf" required type="file" /></label>
          <button>Upload</button>
        </form>
        <button className="secondary" onClick={() => setSession(null)}>Sign out</button>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div><p className="eyebrow">Secure document workflow</p><h1>Upload, place, send, sign, and audit PDFs.</h1></div>
          <div className="account"><span>{session.user.name.slice(0, 2).toUpperCase()}</span><div><strong>{session.user.name}</strong><small>{session.user.email}</small></div></div>
        </header>
        {notice ? <div className="notice">{notice}</div> : null}
        <section className="stats">
          <Stat label="Documents" value={docs.length} /><Stat label="Pending" value={counts.pending || 0} /><Stat label="Signed" value={counts.signed || 0} /><Stat label="Rejected" value={counts.rejected || 0} />
        </section>
        <section className="grid">
          <DocList active={active?.id} docs={docs} onSelect={setActiveId} />
          {active && detail ? <Editor detail={detail} doc={active} onFinalize={finalize} onRequest={requestSignature} /> : <div className="panel empty">Upload a PDF to begin.</div>}
        </section>
      </section>
    </main>
  );
}

function Auth({ mode, notice, onAuth, onMode }) {
  return (
    <main className="auth">
      <section className="auth-card">
        <div><p className="eyebrow">Document Signature App</p><h1>DocuSign-style signing with audit trails.</h1><p>Local full-stack app with JWT auth, PDF storage, public signing links, status tracking, and completion certificates.</p></div>
        <form className="stack" onSubmit={onAuth}>
          <div className="tabs"><button className={mode === "login" ? "active" : ""} type="button" onClick={() => onMode("login")}>Login</button><button className={mode === "register" ? "active" : ""} type="button" onClick={() => onMode("register")}>Register</button></div>
          {mode === "register" ? <label>Name<input name="name" placeholder="Alice Morgan" /></label> : null}
          <label>Email<input name="email" required type="email" /></label>
          <label>Password<input name="password" required type="password" /></label>
          {notice ? <div className="notice">{notice}</div> : null}
          <button>{mode === "login" ? "Enter workspace" : "Create account"}</button>
        </form>
      </section>
    </main>
  );
}

function DocList({ active, docs, onSelect }) {
  return <aside className="panel doc-list"><h2>Documents</h2>{docs.map((doc) => <button className={doc.id === active ? "active" : ""} key={doc.id} onClick={() => onSelect(doc.id)}><strong>{doc.name}</strong><small>{doc.fileName}</small><span className={`status ${doc.status}`}>{labels[doc.status]}</span></button>)}</aside>;
}

function Editor({ detail, doc, onFinalize, onRequest }) {
  const [pos, setPos] = useState({ x: 50, y: 58 });
  function place(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    setPos({ x: Math.round(((event.clientX - rect.left) / rect.width) * 100), y: Math.round(((event.clientY - rect.top) / rect.height) * 100) });
  }
  return (
    <section className="panel editor">
      <div className="doc-head"><div><p className="eyebrow">{labels[doc.status]}</p><h2>{doc.name}</h2></div><button onClick={onFinalize}>Finalize</button></div>
      <div className="editor-grid">
        <div className="pdf" onClick={place}><iframe src={`${API}${detail.fileUrl}`} title={doc.name} /><div className="marker" style={{ left: `${pos.x}%`, top: `${pos.y}%` }}>Signature</div></div>
        <form className="panel stack request" onSubmit={(event) => onRequest(event, pos)}><h3>Signature request</h3><label>Signer name<input name="signerName" required /></label><label>Signer email<input name="signerEmail" type="email" /></label><div className="coords"><span>X {pos.x}%</span><span>Y {pos.y}%</span></div><button>Create signing link</button></form>
      </div>
      <section className="activity"><Panel title="Signatures">{detail.signatures.map((sig) => <article key={sig.id}><strong>{sig.signerName}</strong><span className={`status ${sig.status}`}>{sig.status}</span><small>{location.origin}/sign/{sig.token}</small></article>)}</Panel><Panel title="Audit trail">{detail.audit.map((log) => <article key={log.id}><strong>{log.action.replaceAll("_", " ")}</strong><p>{log.detail}</p><small>{new Date(log.createdAt).toLocaleString()}</small></article>)}</Panel></section>
    </section>
  );
}

function Signer({ token }) {
  const [payload, setPayload] = useState(null);
  const [notice, setNotice] = useState("");
  useEffect(() => { fetch(`${API}/api/signatures/public/${token}`).then((r) => r.json()).then(setPayload); }, [token]);
  async function complete(action, body) {
    const data = await fetch(`${API}/api/signatures/public/${token}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
    if (data.error) return setNotice(data.error.message);
    setPayload((current) => ({ ...current, signature: data.signature, document: data.document }));
    setNotice(action === "sign" ? "Signed successfully." : "Rejected.");
  }
  if (!payload) return <main className="auth">Loading...</main>;
  return <main className="public"><section className="pdf"><iframe src={`${API}${payload.fileUrl}`} title={payload.document.name} /><div className="marker" style={{ left: `${payload.signature.x}%`, top: `${payload.signature.y}%` }}>Sign here</div></section><aside className="panel public-panel"><p className="eyebrow">Signing request</p><h1>{payload.document.name}</h1><span className={`status ${payload.signature.status}`}>{payload.signature.status}</span>{notice ? <div className="notice">{notice}</div> : null}{payload.signature.status === "pending" ? <SignerForm onComplete={complete} /> : null}</aside></main>;
}

function SignerForm({ onComplete }) {
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  return <div className="stack"><label>Legal name<input value={name} onChange={(e) => setName(e.target.value)} /></label><button onClick={() => onComplete("sign", { signerName: name })}>Accept and sign</button><label>Rejection reason<textarea value={reason} onChange={(e) => setReason(e.target.value)} /></label><button className="danger" onClick={() => onComplete("reject", { reason })}>Reject</button></div>;
}

function Panel({ title, children }) { return <section className="panel feed"><h3>{title}</h3>{children}</section>; }
function Stat({ label, value }) { return <article className="panel stat"><small>{label}</small><strong>{value}</strong></article>; }
function readDataUrl(file) { return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file); }); }
function useStored(key, initial) { const [value, setValue] = useState(() => JSON.parse(localStorage.getItem(key) || "null") || initial); const update = (next) => { setValue(next); localStorage.setItem(key, JSON.stringify(next)); }; return [value, update]; }

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
