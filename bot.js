require('dotenv').config();

const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  StringSelectMenuBuilder
} = require('discord.js');

const admin = require('firebase-admin');
const fs = require('fs');

// LISTA DE SENHAS SIMPLES PARA SORTEIO
const senhaSorteada = String(Math.floor(1000 + Math.random() * 9000));

// 🔄 IMPORTAÇÕES DO WHATSAPP (Adicionado a mensagemCodigoPix aqui no topo)
const { 
  conectarWhatsApp, 
  conectarWhatsAppPessoal,
  enviarMensagem, 
  mensagemNovoPedido, 
  mensagemPix, 
  mensagemCodigoPix,
  mensagemStatus,
  mensagemMotoboy,
  ligarNotificacoes,
  desligarNotificacoes,
  statusNotificacoes
} = require('./whatsapp');

/* FIREBASE — credenciais via .env (mesmo padrão do server.js da impressora),
   em vez de um arquivo firebase-key.json separado no disco */
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId:   process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey:  process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();

/* DISCORD */
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

const CHANNEL_ID = process.env.DISCORD_CHANNEL_ID || '1503577826207600823';
const SENT_FILE = './sent_orders.json';

function carregarEnviados() {
  try {
    if (fs.existsSync(SENT_FILE)) {
      const data = JSON.parse(fs.readFileSync(SENT_FILE, 'utf8'));
      return new Set(data);
    }
  } catch(err) {
    console.error('Erro ao carregar sent_orders.json:', err.message);
  }
  return new Set();
}

function salvarEnviados(set) {
  try {
    fs.writeFileSync(SENT_FILE, JSON.stringify([...set]), 'utf8');
  } catch(err) {
    console.error('Erro ao salvar sent_orders.json:', err.message);
  }
}

const sentOrders = carregarEnviados();

/* BOT ONLINE */
client.once('ready', () => {
  console.log(`Bot do Discord online: ${client.user.tag}`);
  conectarWhatsApp(); 
  conectarWhatsAppPessoal();
  listenOrders();
  listenConfig();
});

/* ESCUTAR CONFIGURAÇÕES EM TEMPO REAL */
function listenConfig() {
  db.collection('config').doc('settings').onSnapshot((doc) => {
    if (!doc.exists) return;
    const data = doc.data();
    if (data.whatsapp_notif === false) {
      desligarNotificacoes();
      console.log('🔕 Notificações de WhatsApp DESATIVADAS via Painel Admin.');
    } else {
      ligarNotificacoes();
      console.log('🔔 Notificações de WhatsApp ATIVADAS via Painel Admin.');
    }
  }, (err) => {
    console.warn('⚠️ Erro ao escutar config no Firebase:', err.message);
  });
}

/* ESCUTAR PEDIDOS DO BANCO E EXIBIR NO DISCORD */
async function listenOrders() {
  db.collection('orders')
    .orderBy('createdAt', 'desc')
    .onSnapshot(async (snapshot) => {

      for (const change of snapshot.docChanges()) {
        if (change.type !== 'added') continue;

        const orderId = change.doc.id;

        if (sentOrders.has(orderId)) {
          continue;
        }

        const order = change.doc.data();
        const agora = Date.now();
        const criado = order.createdAt || 0;

        if (agora - criado > 5 * 60 * 1000) {
          sentOrders.add(orderId);
          salvarEnviados(sentOrders);
          continue;
        }

        sentOrders.add(orderId);
        salvarEnviados(sentOrders);

        console.log(`📺 Exibindo painel no Discord para o pedido: #${order.orderId || '?'}`);

        // 1. GERAR SENHA ALEATÓRIA E SALVAR NO FIRESTORE PARA USAR DEPOIS
        const senhaSorteada = String(Math.floor(1000 + Math.random() * 9000));
        await db.collection('orders').doc(orderId).update({ senhaEntrega: senhaSorteada });
        order.senhaEntrega = senhaSorteada; 

        // 2. GERAR LINK DO GOOGLE MAPS (CORRIGIDO URL E INTERPOLAÇÃO DE TEXTO)
        const enderecoCompleto = `${order.address}, ${order.number} ${order.complement || ''}`;
        const googleMapsLink = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(enderecoCompleto)}`;

        // ==========================================
        // DISPAROS DO WHATSAPP PARA O CLIENTE
        // ==========================================
        if (order.phone) {
          const textoPedido = mensagemNovoPedido(order);
          await enviarMensagem(order.phone, textoPedido);

          if (order.payment === 'Pix') {
            // Envia a mensagem explicativa de introdução
            const textoPix = mensagemPix(order);
            await enviarMensagem(order.phone, textoPix);

            // Envia APENAS o código isolado formatado em bloco (copia com 1 clique)
            const codigoFormatado = mensagemCodigoPix(order);
            await enviarMensagem(order.phone, codigoFormatado);
            
            console.log(`💸 Código Pix isolado e formatado enviado para: ${order.customer}`);
          }
        }

        // ==========================================
        // ROTINA DE MÚLTIPLOS MOTOBOYS
        // ==========================================
        let motoboyOn = false;
        let listaMotoboys = [];
        try {
          const configSnap = await db.collection('config').doc('settings').get();
          if (configSnap.exists) {
            const configData = configSnap.data();
            motoboyOn = configData.motoboy_on === true || configData.motoboy_on === 'true';
            listaMotoboys = configData.motoboys || []; 
          }
        } catch (configErr) {
          console.warn('⚠️ Erro ao ler config do motoboy no Firebase:', configErr.message);
        }

        const distanciaKm = Number(order.distanciaKm) || 0;

        if (motoboyOn && distanciaKm > 3) {
          const motoboysAtivos = listaMotoboys.filter(m => m.active === true);
          
          if (motoboysAtivos.length > 0) {
            const textoMotoboy = mensagemMotoboy(order, senhaSorteada, googleMapsLink);
            
            for (const motoboy of motoboysAtivos) {
              if (motoboy.phone) {
                await enviarMensagem(motoboy.phone, textoMotoboy);
                console.log(` 🛵 Notificação disparada para o Motoboy Ativo: ${motoboy.name} (${motoboy.phone})`);
              }
            }
            console.log(`✅ Sucesso: Alerta de pedido enviado para todos os (${motoboysAtivos.length}) motoboys ativos.`);
          } else {
            console.warn('⚠️ O sistema de motoboy está ligado, mas nenhum motoboy individual está ativado no painel.');
          }
        } else {
          console.log(`ℹ️ Motoboys não notificados | Painel Geral Ativo: ${motoboyOn} | Distância do pedido: ${distanciaKm.toFixed(1)} km`);
        }
        // ==========================================

        /* ENVIAR EMBED/ANSI AO CANAL DO DISCORD */
        try {
          const channel = await client.channels.fetch(CHANNEL_ID);

          const menu = new StringSelectMenuBuilder()
            .setCustomId(`status_${orderId}`)
            .setPlaceholder('Atualizar status')
            .addOptions([
              { label: 'Em preparo',        value: 'Em preparo'        },
              { label: 'Saiu para entrega', value: 'Saiu para entrega' },
              { label: 'Entregue',          value: 'Entregue'          }
            ]);

          const row = new ActionRowBuilder().addComponents(menu);

          const msg = await channel.send({
            content:
`\`\`\`ansi
\u001b[1;33m🍣 NOVO PEDIDO — #${order.orderId || '?'}\u001b[0m

\u001b[1;37mCliente:\u001b[0m ${order.customer}
\u001b[1;37mTelefone:\u001b[0m ${order.phone}

\u001b[1;37mEndereço:\u001b[0m
${order.address}, ${order.number}
${order.complement || ''}

\u001b[1;37mPagamento:\u001b[0m ${order.payment}

\u001b[1;36mItens:\u001b[0m
${order.items ? order.items.map(i => `${i.quantity > 1 ? `${i.quantity}x ` : ''}${i.name}`).join('\n') : 'Nenhum item'}

\u001b[1;36mAdicionais:\u001b[0m
🥢 Hashi: ${order.addons?.hashi || 0}

\u001b[1;32mTotal: R$${order.total ? order.total.toFixed(2) : '0.00'}\u001b[0m

\u001b[1;31mStatus: ${order.status || 'Pendente'}\u001b[0m
\`\`\``,
            components: [row]
          });

          setTimeout(async () => {
            try {
              await msg.delete();
            } catch (err) {}
          }, 10 * 60 * 60 * 1000);

        } catch (err) {
          console.error('Erro ao renderizar painel no Discord:', err.message);
        }
      }
    });
}

/* INTERAÇÃO: ALTERAR STATUS NO BANCO E NOTIFICAR CLIENTE */
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isStringSelectMenu()) return;
  if (!interaction.customId.startsWith('status_')) return;

  try {
    const value = interaction.values[0];
    const orderId = interaction.customId.replace('status_', '');

    await db.collection('orders').doc(orderId).update({ status: value });

    const orderDoc = await db.collection('orders').doc(orderId).get();
    
    if (orderDoc.exists) {
      const orderData = orderDoc.data();
      if (orderData.phone) {
        const textoStatus = mensagemStatus(orderData, value, orderData.senhaEntrega);
        await enviarMensagem(orderData.phone, textoStatus);
      }
    }

    await interaction.reply({
      content: `✅ Status sincronizado no banco e enviado ao WhatsApp: ${value}`,
      ephemeral: true
    });
    
  } catch (err) {
    console.error('Erro ao persistir novo status / enviar WhatsApp:', err.message);
    await interaction.reply({
      content: `❌ Falha ao atualizar dados ou notificar cliente.`,
      ephemeral: true
    }).catch(() => {});
  }
});

/* CONTROLE DE NOTIFICAÇÕES VIA DISCORD */
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (!message.content.startsWith('!notif')) return;

  const arg = message.content.split(' ')[1]?.toLowerCase();

  if (arg === 'on') {
    ligarNotificacoes();
    await message.reply('🔔 Notificações de WhatsApp **ligadas**.');
  } else if (arg === 'off') {
    desligarNotificacoes();
    await message.reply('🔕 Notificações de WhatsApp **desligadas**.');
  } else if (arg === 'status') {
    const ativo = statusNotificacoes();
    await message.reply(`Notificações estão: **${ativo ? '🔔 ligadas' : '🔕 desligadas'}**`);
  } else {
    await message.reply('Comandos disponíveis: `!notif on` | `!notif off` | `!notif status`');
  }
});

/* AUTENTICAÇÃO DO BOT */
client.login(process.env.DISCORD_TOKEN);
