const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const { fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { execFile } = require('child_process');

// Logger silencioso do Baileys (se o pino não for encontrado, o bot continua normalmente)
let baileysLogger;
try { baileysLogger = require('pino')({ level: 'silent' }); } catch (e) { baileysLogger = undefined; }

let sock = null;
let sockPessoal = null;
let notificacoesAtivas = true;

/* ==========================================================
   ALERTA SONORO + POPUP DE MENSAGENS RECEBIDAS
   - Vale para o número comercial e para o pessoal
   - Respeita o toggle (painel admin / !notif on|off)
   - Som: arquivo .wav do Windows -> beep -> SystemSounds (cai para o próximo se um falhar)
   - Texto do cliente nunca vira código (-EncodedCommand + aspas escapadas)
   ========================================================== */

const WAV_ALERTA = 'C:\\Windows\\Media\\Windows Notify System Generic.wav';

const fs = require('fs');
const POWERSHELL_EXE = (() => {
  const caminho = (process.env.SystemRoot || 'C:\\Windows') + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  try { return fs.existsSync(caminho) ? caminho : 'powershell.exe'; } catch (e) { return 'powershell.exe'; }
})();

function executarPowerShell(script, rotulo, { esconder = true, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: esconder, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) console.error(`⚠️ Falha no alerta (${rotulo}):`, String(stderr || err.message).trim());
        resolve();
      }
    );
  });
}

// Escapa texto para uma string literal do PowerShell (inclui aspas curvas, que o PS trata como aspas simples)
function psStr(s) {
  const limpo = String(s)
    .replace(/\r/g, '')
    .replace(/['\u2018\u2019\u201A\u201B]/g, "''")
    .slice(0, 400);
  return `'${limpo}'`;
}

// Fila de beeps: toca um por vez, e descarta o excesso se chegar uma rajada de mensagens
let beepsPendentes = 0;
let filaBeep = Promise.resolve();

function tocarSom(vezes) {
  if (beepsPendentes >= 4) return;
  beepsPendentes++;

  const script = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms

# 1) Tenta API nativa MessageBeep via user32.dll (funciona melhor que [console]::Beep em muitos ambientes)
try {
  Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool MessageBeep(uint uType);' -Name 'Win32Beep' -Namespace 'KaizoraAudio' -PassThru | Out-Null
} catch {}

$wavCandidatos = @(
  '${WAV_ALERTA.replace(/'/g, "''")}',
  'C:\Windows\Media\Windows Notify System Generic.wav',
  'C:\Windows\Media\Windows Notify.wav',
  'C:\Windows\Media\Windows Ding.wav',
  'C:\Windows\Media\chimes.wav',
  'C:\Windows\Media\notify.wav'
)
$wavEncontrado = $wavCandidatos | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

1..${vezes} | ForEach-Object {
  try { [KaizoraAudio.Win32Beep]::MessageBeep(0x00000040) | Out-Null } catch {}
  try { [console]::Beep(1000, 90) } catch {}
  Start-Sleep -Milliseconds 60
}
`;

  filaBeep = filaBeep
    .then(() => executarPowerShell(script, 'som', { timeoutMs: 15000 }))
    .finally(() => { beepsPendentes--; });
}

// Só um popup aberto por vez (evita empilhar janelas); o beep continua tocando em toda mensagem
let popupAberto = false;

function mostrarPopup(de, texto) {
  if (popupAberto) return;
  popupAberto = true;
  const script =
    `Add-Type -AssemblyName System.Windows.Forms\n` +
    `$f = New-Object System.Windows.Forms.Form\n` +
    `$f.TopMost = $true\n` +
    `[System.Windows.Forms.MessageBox]::Show($f, ${psStr('De: ' + de + '\n' + texto)}, 'Kaizora — WhatsApp') | Out-Null`;
  executarPowerShell(script, 'popup', { esconder: false, timeoutMs: 10 * 60 * 1000 })
    .finally(() => { popupAberto = false; });
}

function notificarMensagem(origem, de, texto, { popup = false, vezes = 3 } = {}) {
  if (!notificacoesAtivas) {
    console.log(`🔕 [${origem}] alerta ignorado (notificações desligadas)`);
    return;
  }
  if (process.platform !== 'win32') {
    console.warn(`⚠️ [${origem}] alertas sonoros só funcionam em Windows (rodando em ${process.platform})`);
    return;
  }
  console.log(`🔔 [${origem}] disparando alerta sonoro`);
  tocarSom(vezes);
  if (popup) mostrarPopup(de, texto);
}

function testarAlerta() {
  console.log('🧪 Teste de alerta sonoro solicitado');
  const estavaAtivo = notificacoesAtivas;
  notificacoesAtivas = true;
  notificarMensagem('teste', 'Teste', 'Alerta de teste da Kaizora', { popup: true, vezes: 2 });
  notificacoesAtivas = estavaAtivo;
}

/* ---------- Leitura da mensagem recebida ---------- */

function desembrulhar(message) {
  let m = message;
  for (let i = 0; i < 4; i++) {
    const interno =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.documentWithCaptionMessage?.message;
    if (!interno) break;
    m = interno;
  }
  return m;
}

function extrairTexto(m) {
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    (m.imageMessage ? '📷 Imagem' :
     m.videoMessage ? '🎥 Vídeo' :
     m.audioMessage ? '🎤 Áudio' :
     m.documentMessage ? '📄 Documento' :
     m.stickerMessage ? '🏷️ Sticker' :
     m.contactMessage ? '👤 Contato' :
     m.locationMessage ? '📍 Localização' :
     '(mensagem)')
  );
}

// Mensagens só de protocolo/chaves/reação não são mensagens de cliente
function ehSomenteTecnica(m) {
  const chaves = Object.keys(m).filter(k => k !== 'messageContextInfo');
  if (chaves.length === 0) return true;
  const tecnicas = ['protocolMessage', 'senderKeyDistributionMessage', 'reactionMessage'];
  return chaves.every(k => tecnicas.includes(k));
}

function numeroDe(msg) {
  const alt = msg.key.remoteJidAlt;
  const jid = (alt && alt.endsWith('@s.whatsapp.net')) ? alt : msg.key.remoteJid;
  const numero = String(jid).split('@')[0];
  return msg.pushName ? `${numero} (${msg.pushName})` : numero;
}

const idsJaAvisados = new Set();
function jaAvisou(id) {
  if (!id) return false;
  if (idsJaAvisados.has(id)) return true;
  idsJaAvisados.add(id);
  if (idsJaAvisados.size > 500) idsJaAvisados.delete(idsJaAvisados.values().next().value);
  return false;
}

function timestampMs(msg) {
  const t = msg.messageTimestamp;
  if (!t) return Date.now();
  const seg = (typeof t === 'object' && typeof t.toNumber === 'function')
    ? t.toNumber()
    : (typeof t === 'object' && typeof t.low === 'number')
      ? t.low
      : Number(t);
  return Number.isFinite(seg) && seg > 0 ? seg * 1000 : Date.now();
}

// Trata TODAS as mensagens diretas recebidas (comercial e pessoal)
function tratarMensagensRecebidas(origem, { messages, type }, opcoes) {
  // Mensagens que chegaram enquanto o bot reconectava vêm como "append": avisa se forem recentes
  const recente = (msg) => Date.now() - timestampMs(msg) < 2 * 60 * 1000;
  if (type !== 'notify' && type !== 'append') return;

  for (const msg of messages) {
    try {
      const jid = msg.key?.remoteJid || '';
      if (jid.endsWith('@g.us')) continue;
      if (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) continue;

      // Log de diagnóstico de TODA mensagem direta que chega ao bot (antes de qualquer filtro)
      console.log(`📨 [${origem}] evento de mensagem: type=${type} fromMe=${msg.key?.fromMe === true} conteudo=${msg.message ? 'sim' : 'não'} stub=${msg.messageStubType ?? '-'}`);

      if (msg.key?.fromMe) continue;
      if (type === 'append' && !recente(msg)) {
        console.log(`⏭️ [${origem}] append antigo ignorado (id=${msg.key?.id})`);
        continue;
      }
      if (jaAvisou(msg.key?.id)) {
        console.log(`⏭️ [${origem}] duplicado ignorado (id=${msg.key?.id})`);
        continue;
      }

      const rotulo = origem === 'pessoal' ? '[PESSOAL] ' : '';
      const de = numeroDe(msg);

      // Mensagem que não deu para descriptografar (ex.: sessão nova): ainda assim avisa
      if (!msg.message) {
        const falhaDecrypt = msg.messageStubType === 2 || msg.messageStubType === 'CIPHERTEXT';
        if (!falhaDecrypt) {
          console.log(`⏭️ [${origem}] sem conteúdo e stub não é CIPHERTEXT (stub=${msg.messageStubType})`);
          continue;
        }
        console.log(`\n📩 ${rotulo}MENSAGEM RECEBIDA DE: ${de}`);
        console.log('💬 (não foi possível ler o conteúdo ainda)\n');
        notificarMensagem(origem, de, '(mensagem ainda não descriptografada)', opcoes);
        continue;
      }

      const conteudo = desembrulhar(msg.message);
      if (ehSomenteTecnica(conteudo)) {
        console.log(`⏭️ [${origem}] mensagem técnica ignorada (${Object.keys(conteudo).join(', ')})`);
        continue;
      }

      const texto = extrairTexto(conteudo);
      console.log(`\n📩 ${rotulo}MENSAGEM RECEBIDA DE: ${de}`);
      console.log(`💬 "${texto}"\n`);

      notificarMensagem(origem, de, texto, opcoes);
    } catch (err) {
      console.error(`⚠️ [${origem}] erro ao tratar mensagem recebida:`, err.message);
    }
  }
}

console.log(`🔔 Alertas sonoros de WhatsApp: ${notificacoesAtivas ? 'LIGADOS' : 'DESLIGADOS'} (padrão ao iniciar)`);

/* CONECTAR WHATSAPP (NÚMERO COMERCIAL) */
async function conectarWhatsApp(){
  const { state, saveCreds } = await useMultiFileAuthState('auth_whatsapp');
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    ...(baileysLogger ? { logger: baileysLogger } : {})
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messages.upsert', (evento) =>
    tratarMensagensRecebidas('negócio', evento, { popup: true, vezes: 3 }));

  sock.ev.on('connection.update', async(update) => {
    const { connection, lastDisconnect, qr } = update;

    if(qr){
      console.log('\n📱 Escaneie o QR code abaixo com o WhatsApp:\n');
      qrcode.generate(qr, { small: true });
    }

    if(connection === 'close'){
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const motivo = lastDisconnect?.error?.message || lastDisconnect?.error || 'desconhecido';
      const foiLogout = statusCode === DisconnectReason.loggedOut || statusCode === 401;
      const erroProtocolo = statusCode === 405;
      const shouldReconnect = !foiLogout && !erroProtocolo;

      console.error(
        `[NEGÓCIO] Conexão encerrada | statusCode=${statusCode ?? '-'} | erro=${motivo} | reconectar=${shouldReconnect}`
      );

      if (erroProtocolo) {
        console.error('[NEGÓCIO] Falha 405 (handshake/versão rejeitada). Atualize @whiskeysockets/baileys ou verifique a rede antes de ficar tentando em loop.');
        return;
      }

      if(shouldReconnect){
        setTimeout(() => conectarWhatsApp().catch(e => console.error('Erro ao reconectar WhatsApp:', e.message)), 5000);
      }
    } else if(connection === 'open'){
      console.log('✅ WhatsApp conectado com sucesso e pronto para envios!');
    }
  });
}

/* CONECTAR WHATSAPP PESSOAL (21 997921690) */
async function conectarWhatsAppPessoal(){
  const { state, saveCreds } = await useMultiFileAuthState('auth_whatsapp_pessoal');
  const { version } = await fetchLatestBaileysVersion();

  sockPessoal = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    ...(baileysLogger ? { logger: baileysLogger } : {})
  });

  sockPessoal.ev.on('creds.update', saveCreds);

  sockPessoal.ev.on('messages.upsert', (evento) =>
    tratarMensagensRecebidas('pessoal', evento, { popup: false, vezes: 2 }));

  sockPessoal.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\n📱 [PESSOAL] Escaneie o QR code abaixo com o WhatsApp pessoal:\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const motivo = lastDisconnect?.error?.message || lastDisconnect?.error || 'desconhecido';
      const foiLogout = statusCode === DisconnectReason.loggedOut || statusCode === 401;
      const erroProtocolo = statusCode === 405;
      const shouldReconnect = !foiLogout && !erroProtocolo;

      console.error(
        `[PESSOAL] Conexão encerrada | statusCode=${statusCode ?? '-'} | erro=${motivo} | reconectar=${shouldReconnect}`
      );

      if (erroProtocolo) {
        console.error('[PESSOAL] Falha 405 (handshake/versão rejeitada). Atualize @whiskeysockets/baileys ou verifique a rede antes de ficar tentando em loop.');
        return;
      }

      if (shouldReconnect) {
        setTimeout(() => {
          conectarWhatsAppPessoal().catch(e => console.error('Erro ao reconectar WhatsApp pessoal:', e.message));
        }, 5000);
      }
    } else if (connection === 'open') {
      console.log('✅ WhatsApp pessoal conectado com sucesso!');
    }
  });
}

/* ENVIAR MENSAGEM */
async function enviarMensagem(telefone, mensagem){
  if(!sock){
    console.log('❌ Erro: WhatsApp não está conectado.');
    return;
  }

  try {
    let numero = telefone.replace(/\D/g, '');

    if(!numero.startsWith('55')){
      numero = `55${numero}`;
    }

    const [result] = await sock.onWhatsApp(numero);

    if (!result || !result.exists) {
      console.log(`❌ O número ${telefone} não possui WhatsApp válido.`);
      return;
    }

    await sock.sendMessage(result.jid, { text: mensagem });
    console.log(`✅ WhatsApp enviado com sucesso para: ${result.jid}`);

  } catch(err) {
    console.error('Erro ao despachar mensagem no WhatsApp:', err.message);
  }
}

/* MENSAGEM DE NOVO PEDIDO */
function mensagemNovoPedido(order){
  const addons = order.addons || {};

  // Nomes e preços dos adicionais fixos (mesma tabela usada no cupom da impressora).
  // Chave não listada aqui cai no fallback genérico "➕ <chave>".
  const ADDON_INFO = {
    hashi:                    { label: '🥢 Hashi',                            price: 0 },
    pimenta:                  { label: '🌶️ Pimenta de Sichuan',               price: 0 },
    geleia:                   { label: '🌶️ Geleia de Pimenta',                price: 1.00 },
    amendoim:                 { label: '🥜 Amendoim',                         price: 0 },
    talheres:                 { label: '🍴 Talheres',                         price: 0 },
    creamCheeseExtra:         { label: '🧀 Cream Cheese Extra',               price: 1.00 },
    creamCheeseCrocante:      { label: '🧀 Cream Cheese c/ Crocante',         price: 1.50 },
    creamCheeseCouve:         { label: '🧀 Cream Cheese c/ Couve Frita',      price: 1.50 },
    creamCheeseGeleiaPimenta: { label: '🧀 Cream Cheese c/ Geleia de Pimenta', price: 1.50 },
    creamCheeseTemaki:        { label: '🧀 Cream Cheese no Temaki',           price: 1.50 },
  };

  const adicionaisLinhas = [];

  // Adicionais fixos (hashi, geleia, pimenta, amendoim, talheres, cream cheese...)
  for (const [key, qty] of Object.entries(addons)) {
    const quantidade = Number(qty) || 0;
    if (quantidade <= 0) continue;
    if (key.startsWith('custom_')) continue; // esses são tratados abaixo, com nome/preço reais

    const info = ADDON_INFO[key] || { label: `➕ ${key}`, price: 0 };
    const subtotal = info.price * quantidade;
    const precoTexto = subtotal > 0 ? `+R$${subtotal.toFixed(2).replace('.', ',')}` : 'Grátis';
    adicionaisLinhas.push(`${info.label}: ${quantidade} (${precoTexto})`);
  }

  // Adicionais customizados (cadastrados pelo admin). Nome e preço já vêm
  // resolvidos e validados desde a criação do pedido em orders.js.
  if (Array.isArray(order.customAddons)) {
    for (const ca of order.customAddons) {
      const quantidade = Number(ca.quantity) || 0;
      if (quantidade <= 0) continue;
      const subtotal = Number(ca.subtotal ?? (ca.unitPrice * quantidade)) || 0;
      const precoTexto = subtotal > 0 ? `+R$${subtotal.toFixed(2).replace('.', ',')}` : 'Grátis';
      adicionaisLinhas.push(`➕ ${ca.name}: ${quantidade} (${precoTexto})`);
    }
  }

  const adicionaisTexto = adicionaisLinhas.length > 0
    ? adicionaisLinhas.join('\n')
    : 'Nenhum';

  return `🍣 *Kaizora — Confirmação de Pedido*

Olá, *${order.customer}*! Seu pedido foi recebido com sucesso.

📋 *Itens:*
${order.items.map(i => {
  let linha = `• ${i.quantity > 1 ? `${i.quantity}x ` : ''}${i.name}`;
  if (i.isPoke && i.pokeDetails) {
    const pd = i.pokeDetails;
    const salada = Array.isArray(pd.salada) ? pd.salada.map(s => s.name).join(' + ') : '';
    linha += `\n   Arroz: ${pd.arroz?.name || '-'}` +
             `\n   Proteína: ${pd.proteina?.name || '-'}` +
             `\n   Salada: ${salada || '-'}` +
             `\n   Crocante: ${pd.crocante?.name || '-'}`;
  }
  return linha;
}).join('\n')}

🧾 *Adicionais:*
${adicionaisTexto}

💰 *Total:* R$${order.total.toFixed(2).replace('.', ',')}
💳 *Pagamento:* ${order.payment}

📍 *Entrega em:*
${order.address}, ${order.number}
${order.complement || ''}

⏳ *Status:* ${order.status}

Acompanhe seu pedido por aqui. Obrigado! 🙏`;
}

/* MENSAGEM PIX */
function mensagemPix(order) {
  return `💸 *Kaizora — Pagamento via Pix*

Olá, *${order.customer}*! Para confirmar seu pedido, realize o pagamento.

💰 *Valor:* R$ ${order.total.toFixed(2).replace('.', ',')}

🔑 *Chave Pix (CNPJ):*
67.185.069/0001-08
Banco Stone
Emily da Silva de Araujo

Após o pagamento, envie o *comprovante aqui nessa conversa* para confirmarmos seu pedido. 🙏

⚠️ O pedido só será preparado após a confirmação do pagamento.`;
}

/* CÓDIGO PIX ISOLADO */
function mensagemCodigoPix(order) {
  return `67.185.069/0001-08`;
}

/* MENSAGEM DE STATUS */
function mensagemStatus(order, status, senha) {
  if (status === 'Saiu para entrega') {
    return `🍣 *Seu pedido mudou de status!*\n\n` +
           `Status atual: *${status}* 🛵💨\n\n` +
           `🔑 Para sua segurança, informe esta senha de confirmação ao entregador: *${senha || 'Não gerada'}*`;
  }
  return `🍣 *Seu pedido mudou de status!*\n\n` +
         `Status atual: *${status}*`;
}

/* MENSAGEM MOTOBOY */
function mensagemMotoboy(order, senha, mapsLink) {
  return `🛵 *NOTIFICAÇÃO DE ENTREGA (MOTOBOY)*\n\n` +
         `*Pedido:* #${order.orderId || '?'}\n` +
         `*Cliente:* ${order.customer}\n` +
         `*Endereço:* ${order.address}, ${order.number}\n` +
         `*Complemento:* ${order.complement || 'Não informado'}\n\n` +
         `📍 *Rota no Google Maps:* ${mapsLink}\n\n` +
         `🔑 *Senha para confirmação:* ${senha}`;
}

module.exports = {
  conectarWhatsApp,
  conectarWhatsAppPessoal,
  enviarMensagem,
  mensagemNovoPedido,
  mensagemStatus,
  mensagemPix,
  mensagemCodigoPix,
  mensagemMotoboy,
  testarAlerta,
  ligarNotificacoes: () => { notificacoesAtivas = true; },
  desligarNotificacoes: () => { notificacoesAtivas = false; },
  statusNotificacoes: () => notificacoesAtivas
};
