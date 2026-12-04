const { app, BrowserWindow } = require('electron');
const { createServer } = require('node:http');
const { readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/project-model.mjs', ['project-model.mjs', 'text/javascript; charset=utf-8']],
  ['/simulation.mjs', ['simulation.mjs', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);
let appServer;
let mainWindow;

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startLocalServer() {
  const portFile = join(app.getPath('userData'), 'server-port');
  let preferredPort = 0;
  try {
    const savedPort = Number(await readFile(portFile, 'utf8'));
    if (Number.isInteger(savedPort) && savedPort > 0 && savedPort <= 65535) {
      preferredPort = savedPort;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const server = createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      response.writeHead(400).end('Invalid request path.');
      return;
    }

    const file = staticFiles.get(pathname);
    if (!file) {
      response.writeHead(404).end('Not found.');
      return;
    }

    readFile(join(app.getAppPath(), file[0])).then((content) => {
      response.writeHead(200, {
        'Content-Type': file[1],
        'Content-Length': content.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : content);
    }).catch((error) => {
      console.error(`Could not serve ${file[0]}:`, error);
      response.writeHead(500).end("Could not load Claudio's Lego Assembly.");
    });
  });

  try {
    await listen(server, preferredPort);
  } catch (error) {
    if (!preferredPort || error.code !== 'EADDRINUSE') throw error;
    await listen(server, 0);
  }

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error("Could not determine Claudio's Lego Assembly server address.");
  }

  await writeFile(portFile, String(address.port), 'utf8');
  appServer = server;
  return `http://127.0.0.1:${address.port}`;
}

async function createMainWindow(origin) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1050,
    minHeight: 700,
    backgroundColor: '#f1f3f7',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`${origin}/`);
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    mainWindow?.focus();
  });

  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.claudioclash.legoassembly');
    }

    const origin = await startLocalServer();
    await createMainWindow(origin);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow(origin).catch((error) => {
          console.error("Could not reopen Claudio's Lego Assembly:", error);
          app.quit();
        });
      }
    });
  }).catch((error) => {
    console.error("Could not start Claudio's Lego Assembly:", error);
    app.quit();
  });
} else {
  app.quit();
}

app.on('before-quit', () => {
  appServer?.close();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
