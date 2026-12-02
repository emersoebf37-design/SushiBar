const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const crypto = require("crypto");

function getPrivateKey() {
  const key = process.env.FIREBASE_PRIVATE_KEY;
  if (!key) throw new Error("FIREBASE_PRIVATE_KEY não definida");
  if (key.includes("\\n")) return key.replace(/\\n/g, "\n");
  if (key.includes("\n")) return key;

  const body = key
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s/g, "");

  const lines = body.match(/.{1,64}/g).join("\n");
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
}

// ========================
// DATAS NO FUSO DO BRASIL
// A Vercel roda em UTC: setHours(0,0,0,0) virava "meia-noite UTC" = 21h do dia anterior em Brasília,
// então os pedidos da noite sumiam de "Pedidos de hoje" depois das 21h.
// ========================
const FUSO_MS = -3 * 60 * 60 * 1000;      // America/Sao_Paulo (UTC-3, sem horário de verão)
const SEMANA_COMECA_NO_DOMINGO = true;    // troque para false para a semana começar na segunda

function inicioDoDiaBR(agora = Date.now()) {
  const d = new Date(agora + FUSO_MS);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - FUSO_MS;
}

function inicioDaSemanaBR(agora = Date.now()) {
  const d = new Date(agora + FUSO_MS);
  const diaSemana = d.getUTCDay(); // 0 = domingo
  const recuar = SEMANA_COMECA_NO_DOMINGO ? diaSemana : (diaSemana + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - FUSO_MS - recuar * 24 * 60 * 60 * 1000;
}

// Comparação de senha sem vazar tempo de resposta
function senhaConfere(recebida, esperada) {
  if (typeof recebida !== "string" || typeof esperada !== "string" || !esperada) return false;
  const a = crypto.createHash("sha256").update(recebida).digest();
  const b = crypto.createHash("sha256").update(esperada).digest();
  return crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");

  if (req.method === "OPTIONS") return res.status(200).end();

  // Sem senha configurada, NUNCA libera acesso
  // (antes: com ADMIN_PASSWORD ausente, "undefined === undefined" liberava login e rotas sem autenticação)
  if (!process.env.ADMIN_PASSWORD) {
    console.error("ADMIN_PASSWORD não definida no ambiente.");
    return res.status(500).json({ error: "Servidor sem senha de admin configurada." });
  }

  // Firebase inicializado DENTRO do handler
  let db;
  try {
    if (!getApps().length) {
      initializeApp({
        credential: cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: getPrivateKey(),
        }),
      });
    }
    db = getFirestore();
  } catch (e) {
    console.error("ERRO FIREBASE:", e.message);
    return res.status(500).json({ error: "Erro ao conectar ao banco de dados." });
  }

  // ========================
  // POST /api/admin?action=login
  // ========================
  if (req.method === "POST" && req.query.action === "login") {
    const { password } = req.body || {};
    if (senhaConfere(password, process.env.ADMIN_PASSWORD)) {
      // Mantido como estava: os outros endpoints (products, poke, inventory) validam este mesmo token
      return res.status(200).json({ success: true, token: process.env.ADMIN_PASSWORD });
    }
    return res.status(401).json({ error: "Senha incorreta." });
  }

  // Verifica token em todas as outras rotas
  const token = (req.headers.authorization || "").replace("Bearer ", "");
  if (!senhaConfere(token, process.env.ADMIN_PASSWORD)) {
    return res.status(401).json({ error: "Não autorizado." });
  }

  // ========================
  // GET /api/admin
  // ========================
  if (req.method === "GET") {
    try {
      const configRef = db.collection("config").doc("settings");
      const configSnap = await configRef.get();
      const config = configSnap.exists ? configSnap.data() : {
        motoboy_on: false,
        restaurante_aberto: true,
        whatsapp_notif: true,
        produtos_esgotados: [],
        combos_esgotados: [],
        motoboys: [],
      };

      const agora = Date.now();
      const inicioHoje = inicioDoDiaBR(agora);
      const inicioSemana = inicioDaSemanaBR(agora);

      // Uma única consulta traz a semana; "hoje" é filtrado a partir dela
      const ordersSnap = await db
        .collection("orders")
        .where("createdAt", ">=", inicioSemana)
        .orderBy("createdAt", "desc")
        .get();

      const pedidosHoje = [];
      const pedidosSemana = []; // versão enxuta, só o necessário para o placar
      let totalDia = 0;

      ordersSnap.forEach(doc => {
        const order = doc.data();
        const createdAt = Number(order.createdAt) || 0;

        pedidosSemana.push({
          id: doc.id,
          orderId: order.orderId,
          customer: order.customer,
          total: Number(order.total) || 0,
          status: order.status,
          createdAt,
        });

        if (createdAt >= inicioHoje) {
          pedidosHoje.push({ id: doc.id, ...order });
          totalDia += Number(order.total) || 0;
        }
      });

      const ticketMedio = pedidosHoje.length > 0
        ? totalDia / pedidosHoje.length
        : 0;

      return res.status(200).json({
        config,
        pedidosHoje,
        pedidosSemana,
        totalDia,
        ticketMedio,
        totalPedidos: pedidosHoje.length,
      });

    } catch (error) {
      console.error("Erro no admin GET:", error);
      return res.status(500).json({ error: "Erro ao buscar dados." });
    }
  }

  // ========================
  // POST /api/admin?action=update
  // ========================
  if (req.method === "POST" && req.query.action === "update") {
    try {
      const body = req.body || {};
      const dados = { updatedAt: Date.now() };

      // Só grava o que veio na requisição e usa merge.
      // Antes: set() sem merge apagava tudo que o admin não enviava
      // (produtos_esgotados / combos_esgotados voltavam para [] a cada toggle).
      for (const campo of ["motoboy_on", "restaurante_aberto", "whatsapp_notif"]) {
        if (typeof body[campo] === "boolean") dados[campo] = body[campo];
      }
      for (const campo of ["produtos_esgotados", "combos_esgotados"]) {
        if (Array.isArray(body[campo])) dados[campo] = body[campo];
      }
      if (Array.isArray(body.motoboys)) {
        dados.motoboys = body.motoboys
          .map(m => ({
            name: String(m?.name || "").trim().slice(0, 80),
            phone: String(m?.phone || "").replace(/\D/g, ""),
            active: m?.active === true,
          }))
          .filter(m => m.name && m.phone);
      }

      await db.collection("config").doc("settings").set(dados, { merge: true });

      return res.status(200).json({ success: true });
    } catch (error) {
      console.error("Erro ao salvar config:", error);
      return res.status(500).json({ error: "Erro ao salvar configurações." });
    }
  }

  // ========================
  // POST /api/admin?action=reprint
  // ========================
  if (req.method === "POST" && req.query.action === "reprint") {
    const { orderId } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ error: "orderId obrigatório." });
    }

    const reprintPort = process.env.REPRINT_PORT || "3099";
    const reprintSecret = process.env.REPRINT_SECRET || "kaizora-reprint";

    try {
      const http = require("http");
      const payload = JSON.stringify({ orderId: Number(orderId), secret: reprintSecret });

      await new Promise((resolve, reject) => {
        const request = http.request(
          {
            hostname: "127.0.0.1",
            port: reprintPort,
            path: "/reprint",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            },
          },
          (response) => {
            let data = "";
            response.on("data", chunk => { data += chunk; });
            response.on("end", () => {
              if (response.statusCode === 200) {
                resolve(JSON.parse(data));
              } else {
                try {
                  reject(new Error(JSON.parse(data).error || `Status ${response.statusCode}`));
                } catch {
                  reject(new Error(`Status ${response.statusCode}`));
                }
              }
            });
          }
        );
        request.on("error", reject);
        request.write(payload);
        request.end();
      });

      return res.status(200).json({ success: true });
    } catch (err) {
      console.error("Erro na reimpressão:", err.message);
      return res.status(500).json({ error: err.message });
    }
  }

  return res.status(405).json({ error: "Método não permitido." });
}
