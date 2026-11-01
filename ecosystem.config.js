module.exports = {
  apps: [
    {
      name: "kaizora-bot",
      script: "./bot.js", // Discord + WhatsApp (bot.js importa whatsapp.js internamente)
      watch: false,
      autorestart: true,
      env: {
        NODE_ENV: "production",
      },
    },
    {
      name: "kaizora-impressora",
      script: "./server.js",
      watch: false,
      autorestart: true,
      max_restarts: 10,
      restart_delay: 3000, // dá tempo pra porta COM/Bluetooth se recuperar antes de tentar de novo
      env: {
        NODE_ENV: "production",
        PRINTER_BT_COM: "COM3",
        PRINTER_BT_BAUD: "9600",
        PRINTER_USB_SHARE: "USB001",
        PRINTER_USB_DEVICE: "\\\\?\\usb#vid_28e9&pid_0289#000000000004#{28d78fad-5a12-11d1-ae5b-0000f803a8c2}",
        PRINTER_BT_RETRIES: "2",
      },
    },
  ],
};
