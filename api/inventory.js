const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { DISH_INGREDIENTS } = require("../lib/dishIngredients");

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

// Ingredientes base padrão com nome legível
const DEFAULT_INGREDIENTS = [
  { id: "nori",             name: "Nori",                   unit: "un",      qty: 50 },
  { id: "arroz-japones",    name: "Arroz Japonês",          unit: "pct",     qty: 2, optional: true },
  { id: "salmao",           name: "Salmão",                 unit: "porção",     qty: 10  },
  { id: "couve",            name: "Couve",                  unit: "maço",    qty: 5, optional: true },
  { id: "camarao",          name: "Camarão",                unit: "porção",      qty: 5  },
  { id: "cream-cheese",     name: "Cream Cheese",           unit: "pct",     qty: 1, optional: true },
  { id: "massa-harumaki",   name: "Massa de Harumaki",      unit: "un",     qty: 10 },
  { id: "doce-de-leite",    name: "Doce de Leite",          unit: "pct",     qty: 1, optional: true },
  { id: "skin",             name: "Skin de Salmão",         unit: "porção",     qty: 1  },
  { id: "kani",             name: "Kani",                   unit: "porção",  qty: 10  },
  { id: "bolinho-bacalhau", name: "Bolinho de Bacalhau",    unit: "un",      qty: 50 },
  { id: "croquete-camarao", name: "Croquete de Camarão",    unit: "un", qty: 30 },
  { id: "camarao-empanado", name: "Camarão Empanado",       unit: "unidade", qty: 20 },
  { id: "macarrao",         name: "Macarrão",               unit: "porção",  qty: 10  },
  { id: "frango",           name: "Frango",                 unit: "porção",   qty: 3  },
  { id: "calabresa",        name: "Calabresa",              unit: "porção",   qty: 2  },
  { id: "carne",            name: "Carne",                  unit: "porção",   qty: 2  },
  { id: "misto",            name: "Misto (frango+carne+...)", unit: "porção", qty: 5 },
  { id: "legumes",          name: "Legumes (repolho, brócoli, cebola, cenoura)", unit: "un", qty: 5 },
  { id: "coca-lata",        name: "Coca Cola Lata",         unit: "un", qty: 24 },
  { id: "guarana-lata",     name: "Guaraná Antártica Lata", unit: "un", qty: 24 },
  { id: "coxinha",          name: "Coxinha de Salmao",      unit: "un", qty: 5 },

  { id: "Temaki",           name: "Temaki",                 unit: "un", qty: 5, producible:true,
    recipe: [
      {id: "nori",   qty:1},
      {id: "salmao", qty:1},
    ]
   },

  // Rolls produzíveis
  { id: "roll-hot-camarao", name: "Roll Hot Camarão",       unit: "porção8", qty: 5,  producible: true,
    recipe: [
      { id: "nori",         qty: 1 },
      { id: "camarao",      qty: 1 },
    ]
  },
  { id: "roll-hot-salmao",  name: "Roll Hot Salmão",        unit: "porção8", qty: 5,  producible: true,
    recipe: [
      { id: "nori",         qty: 1 },
      { id: "salmao",       qty: 1 },
    ]
  },
  { id: "roll-haru-hot",    name: "Roll Haru Hot",          unit: "porção8", qty: 5,  producible: true,
    recipe: [
      { id: "massa-harumaki", qty: 1 },
      { id: "salmao",         qty: 1 },
    ]
  },
  { id: "roll-hot-skin",    name: "Roll Hot Skin",          unit: "porção8", qty: 5,  producible: true,
    recipe: [
      { id: "nori",         qty: 1 },
      { id: "skin",         qty: 1 },
    ]
  },
  { id: "roll-hot-kani",    name: "Roll Hot Kani",          unit: "porção8", qty: 5,  producible: true,
    recipe: [
      { id: "nori",         qty: 1 },
      { id: "kani",         qty: 1 },
    ]
  },
];

// Retorna os nomes de pratos que ficam esgotados se o ingrediente acabar
function getDishesBlockedBy(ingredientId) {
  const blocked = [];
  for (const [dish, ings] of Object.entries(DISH_INGREDIENTS)) {
    const ing = ings.find(i => i.id === ingredientId);
    if (ing && ing.type === "required") blocked.push(dish);
  }
  return blocked;
}

// ========================
// API HANDLER
// ========================
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();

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
    return res.status(500).json({ error: "Erro ao conectar ao banco de dados." });
  }

  const token = req.headers.authorization?.replace("Bearer ", "");
  const isAdmin = token === process.env.ADMIN_PASSWORD;

  // ========================
  // GET /api/inventory  —  lê ingredientes + alertas
  // ========================
  if (req.method === "GET") {
    if (!isAdmin) return res.status(401).json({ error: "Não autorizado." });

    try {
      await ensureDefaultIngredients(db);
      const snap = await db.collection("inventory").get();
      const items = [];
      snap.forEach(doc => items.push({ id: doc.id, ...doc.data() }));
      items.sort((a, b) => (a.name || "").localeCompare(b.name || ""));

      const alerts = [];
      for (const item of items) {
        if (item.qty <= 0 && item.producible) {
          alerts.push({ id: item.id, name: item.name, type: "producible_empty", qty: item.qty });
        }
        if (item.qty <= (item.alertQty ?? 2) && !item.producible && !item.optional) {
          alerts.push({ id: item.id, name: item.name, type: "low_stock", qty: item.qty });
        }
      }

      return res.status(200).json({ items, alerts, dishIngredients: DISH_INGREDIENTS });
    } catch (e) {
      return res.status(500).json({ error: "Erro ao buscar inventário." });
    }
  }

  if (!isAdmin) return res.status(401).json({ error: "Não autorizado." });

  // ========================
  // POST /api/inventory?action=update  —  atualizar qty de um ingrediente
  // ========================
  if (req.method === "POST" && req.query.action === "update") {
    try {
      const { id, qty, alertQty } = req.body || {};
      if (!id) return res.status(400).json({ error: "ID não informado." });

      const ref = db.collection("inventory").doc(id);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: "Ingrediente não encontrado." });

      const updates = {};
      if (typeof qty === "number" && qty >= 0) updates.qty = qty;
      if (typeof alertQty === "number" && alertQty >= 0) updates.alertQty = alertQty;
      if (Object.keys(updates).length === 0) return res.status(400).json({ error: "Nenhum campo para atualizar." });

      await ref.update(updates);

      // Se foi atualizar qty manualmente → checar bloqueios de pratos
      const item = { ...snap.data(), ...updates };
      const blocked = item.qty <= 0 ? getDishesBlockedBy(id) : [];

      return res.status(200).json({ success: true, blocked });
    } catch (e) {
      return res.status(500).json({ error: "Erro ao atualizar ingrediente." });
    }
  }

  // ========================
  // POST /api/inventory?action=produce  —  produzir uma porção do roll/item
  // ========================
  if (req.method === "POST" && req.query.action === "produce") {
    try {
      const { id, qty: produceQty = 1 } = req.body || {};
      if (!id) return res.status(400).json({ error: "ID não informado." });

      const ref = db.collection("inventory").doc(id);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: "Item não encontrado." });

      const item = snap.data();
      if (!item.producible || !Array.isArray(item.recipe)) {
        return res.status(400).json({ error: "Este item não possui receita de produção." });
      }

      const batch = db.batch();

      // Deduzir ingredientes da receita
      for (const ing of item.recipe) {
        const ingRef = db.collection("inventory").doc(ing.id);
        batch.update(ingRef, { qty: FieldValue.increment(-(ing.qty * produceQty)) });
      }

      // Incrementar qty do item produzível
      batch.update(ref, { qty: FieldValue.increment(produceQty) });

      await batch.commit();
      return res.status(200).json({ success: true });
    } catch (e) {
      return res.status(500).json({ error: "Erro ao produzir item." });
    }
  }

  // ========================
  // POST /api/inventory?action=deduct  —  deduzir consumo após pedido (chamado por orders.js)
  // ========================
  if (req.method === "POST" && req.query.action === "deduct") {
    try {
      const { items } = req.body || {};
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "Lista de itens inválida." });
      }

      const batch = db.batch();
      const toAutoEsgot = new Set();

      for (const { dishName, quantity } of items) {
        const recipe = DISH_INGREDIENTS[dishName];
        if (!recipe) continue;

        for (const ing of recipe) {
          if (ing.type === "optional") continue;
          const ingRef = db.collection("inventory").doc(ing.id);
          batch.update(ingRef, { qty: FieldValue.increment(-quantity) });
        }
      }

      await batch.commit();

      // Checar quais ingredientes ficaram zerados → listar pratos bloqueados
      const invSnap = await db.collection("inventory").get();
      const blocked = new Set();
      invSnap.forEach(doc => {
        const d = doc.data();
        if ((d.qty ?? 0) <= 0 && !d.optional && !d.producible) {
          getDishesBlockedBy(doc.id).forEach(dish => blocked.add(dish));
        }
      });

      return res.status(200).json({ success: true, autoBlock: Array.from(blocked) });
    } catch (e) {
      return res.status(500).json({ error: "Erro ao deduzir estoque." });
    }
  }

  return res.status(405).json({ error: "Método não permitido." });
}

async function ensureDefaultIngredients(db) {
  const refs = DEFAULT_INGREDIENTS.map(ing => db.collection("inventory").doc(ing.id));
  const snaps = await db.getAll(...refs);

  const batch = db.batch();
  let missing = 0;

  snaps.forEach((snap, i) => {
    if (snap.exists) return; // não mexe no que já existe
    const ing = DEFAULT_INGREDIENTS[i];
    const toSave = {
      name: ing.name,
      unit: ing.unit,
      qty: ing.qty,
      alertQty: ing.alertQty ?? 2,
    };
    if (ing.optional) toSave.optional = true;
    if (ing.producible) {
      toSave.producible = true;
      toSave.recipe = ing.recipe || [];
    }
    batch.set(refs[i], toSave);
    missing++;
  });

  if (missing > 0) await batch.commit();
}
