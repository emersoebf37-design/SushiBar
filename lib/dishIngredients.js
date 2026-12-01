// Mapa de ingredientes por prato.
// Tipos:
//   required   → esgota o prato automaticamente se qty chegar a 0
//   producible → avisa no inventário mas não esgota o prato (itens em [])
//   optional   → não impacta a venda e NÃO é deduzido por pedido (itens em () e itens entre **)

const DISH_INGREDIENTS = {
  "Sushi Burguer": [
    { id: "nori",          type: "required" },
    { id: "arroz-japones", type: "required" },
    { id: "salmao",        type: "required" },
    { id: "couve",         type: "optional" },
  ],
  "Hot Camarão (8 Unidades)": [
    { id: "roll-hot-camarao", type: "producible" },
  ],
  "Hot Roll Philadelphia Salmão (8 unidades)": [
    { id: "roll-hot-salmao", type: "producible" },
  ],
  "Haru hot Philadelphia Salmão (8 unidades)": [
    { id: "roll-haru-hot", type: "producible" },
  ],
  "Hot Roll Skin (8 unidades)": [
    { id: "roll-hot-skin", type: "producible" },
  ],
  "Hot Roll Kani (8 unidades)": [
    { id: "roll-hot-kani", type: "producible" },
  ],
  "Bolinho de bacalhau (8 unidades)": [
    { id: "bolinho-bacalhau", type: "required" },
  ],
  "Harumaki de Doce de leite (3 unidades)": [
    { id: "massa-harumaki", type: "producible" },
    { id: "doce-de-leite",  type: "optional" },
  ],
  "Big Dog Hot": [
    { id: "nori",             type: "required" },
    { id: "arroz-japones",    type: "required" },
    { id: "salmao",           type: "required" },
    { id: "camarao-empanado", type: "required" },
    { id: "couve",            type: "optional" },
  ],
  "Temaki Frito": [
    { id: "nori",          type: "required" },
    { id: "arroz-japones", type: "required" },
    { id: "salmao",        type: "required" },
  ],
  "Croquete de Camarão (4 unidades)": [
    { id: "croquete-camarao", type: "required" },
  ],
  "Yakisoba de Frango": [
    { id: "macarrao", type: "required" },
    { id: "legumes",  type: "required" },
    { id: "frango",   type: "required" },
  ],
  "Yakisoba de Calabresa": [
    { id: "macarrao",  type: "required" },
    { id: "legumes",   type: "required" },
    { id: "calabresa", type: "required" },
  ],
  "Yakisoba de Carne": [
    { id: "macarrao", type: "required" },
    { id: "legumes",  type: "required" },
    { id: "carne",    type: "required" },
  ],
  "Yakisoba de Legumes": [
    { id: "macarrao", type: "required" },
    { id: "legumes",  type: "required" },
  ],
  "Yakisoba Misto": [
    { id: "macarrao", type: "required" },
    { id: "legumes",  type: "required" },
    { id: "misto",    type: "required" },
  ],
  "Yakisoba Camarão": [
    { id: "macarrao", type: "required" },
    { id: "legumes",  type: "required" },
    { id: "camarao",  type: "required" },
  ],
  "Coca Cola Lata": [
    { id: "coca-lata", type: "required" },
  ],
  "Guaraná Antártica Lata": [
    { id: "guarana-lata", type: "required" },
  ],
};

module.exports = { DISH_INGREDIENTS };
