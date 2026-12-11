const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const API_TOKEN = process.env.API_TOKEN || 'vocalis2026';
const DB_FILE = path.join(__dirname, 'data.json');

app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Carica o inizializza stato su file JSON
function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    return { outbox: [], inbox: [], history: [] };
  }
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return { outbox: [], inbox: [], history: [] };
  }
}

function saveDB(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

// Controllo Token Bearer
function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  if (token !== API_TOKEN) {
    return res.status(401).json({ ok: false, error: 'Token non valido' });
  }
  next();
}

// 1. Health check (per ping UptimeRobot / Render)
app.get('/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// 2. Dal pannello HTML: accoda un SMS da inviare tramite la SIM Android
app.post('/api/send', auth, (req, res) => {
  const { to, message, name } = req.body || {};
  if (!to || !message) {
    return res.status(400).json({ ok: false, error: 'Parametri to e message obbligatori' });
  }

  const cleanPhone = String(to).replace(/[^\d+]/g, '');
  if (!cleanPhone.startsWith('+39') && !cleanPhone.startsWith('39')) {
    return res.status(400).json({ ok: false, error: 'Ammessi solo numeri +39' });
  }

  const normalized = cleanPhone.startsWith('+') ? cleanPhone : `+${cleanPhone}`;
  const db = loadDB();

  const item = {
    id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
    to: normalized,
    name: name || '',
    message: String(message).trim(),
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  db.outbox.push(item);
  db.history.push({ ...item, direction: 'out' });
  saveDB(db);

  res.json({ ok: true, id: item.id, queued: db.outbox.length });
});

// 3. Dal telefono Android: preleva il prossimo SMS in coda da spedire
app.get('/api/queue/next', auth, (req, res) => {
  const db = loadDB();
  const next = db.outbox.find(m => m.status === 'pending');
  if (!next) {
    return res.json({ ok: true, sms: null });
  }
  next.status = 'processing';
  next.pickedAt = new Date().toISOString();
  saveDB(db);

  res.json({ ok: true, sms: next });
});

// 4. Dal telefono Android: conferma che l'SMS è stato spedito dalla SIM
app.post('/api/queue/ack', auth, (req, res) => {
  const { id, status, error } = req.body || {};
  const db = loadDB();
  const idx = db.outbox.findIndex(m => m.id === id);

  if (idx !== -1) {
    const done = db.outbox.splice(idx, 1)[0];
    const h = db.history.find(x => x.id === id);
    if (h) {
      h.status = status || 'sent';
      h.sentAt = new Date().toISOString();
      if (error) h.error = error;
    }
    saveDB(db);
    return res.json({ ok: true, id: done.id });
  }

  res.json({ ok: true, message: 'ID non trovato o già confermato' });
});

// 5. Webhook dal telefono Android: riceve gli SMS in arrivo dai clienti
app.post('/api/webhook/sms-in', auth, (req, res) => {
  const body = req.body || {};
  // Compatibile con più app gateway (from/sender/phoneNumber + message/text/body)
  const rawFrom = body.from || body.sender || body.phoneNumber || body.phone || '';
  const text = body.message || body.text || body.body || '';

  if (!rawFrom || !text) {
    return res.status(400).json({ ok: false, error: 'Mittente o testo mancante' });
  }

  const digits = String(rawFrom).replace(/[^\d+]/g, '');
  const normalized = digits.startsWith('+') ? digits : (digits.startsWith('39') ? `+${digits}` : `+39${digits}`);

  const db = loadDB();
  const incoming = {
    id: Date.now().toString(),
    from: normalized,
    message: String(text).trim(),
    direction: 'in',
    receivedAt: new Date().toISOString()
  };

  db.inbox.push(incoming);
  db.history.push(incoming);
  saveDB(db);

  res.json({ ok: true, received: incoming });
});

// 6. Dal pannello HTML: legge lo storico completo (inviati + risposte)
app.get('/api/messages', auth, (req, res) => {
  const db = loadDB();
  res.json({
    ok: true,
    pendingCount: db.outbox.filter(m => m.status === 'pending').length,
    history: db.history.slice(-500)
  });
});

app.listen(PORT, () => {
  console.log(`Vocalis SMS Gateway attivo sulla porta ${PORT}`);
});
