const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const projectRoot = path.resolve(__dirname, '..');
const publicRoot = path.join(projectRoot, 'dist');
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '0.0.0.0';

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

if (!fs.existsSync(path.join(publicRoot, 'index.html'))) {
  console.error('Mobile build not found. Run: npm run build');
  process.exit(1);
}

function safePathForUrl(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const requested = decoded === '/' ? '/index.html' : decoded;
  const resolved = path.resolve(publicRoot, `.${requested}`);
  if (resolved !== publicRoot && !resolved.startsWith(publicRoot + path.sep)) return null;
  return resolved;
}

function sendFile(res, filePath, method) {
  const extension = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  const headers = {
    'Content-Type': mimeTypes[extension] || 'application/octet-stream',
    'Content-Length': stat.size,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };

  if (extension === '.html' || extension === '.webmanifest' || path.basename(filePath) === 'sw.js') {
    headers['Cache-Control'] = 'no-cache';
  } else if (filePath.includes(`${path.sep}cards${path.sep}`)) {
    headers['Cache-Control'] = 'public, max-age=604800, immutable';
  } else {
    headers['Cache-Control'] = 'public, max-age=3600';
  }

  res.writeHead(200, headers);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  let filePath = safePathForUrl(req.url || '/');
  if (!filePath) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      if (!path.extname(filePath)) {
        filePath = path.join(publicRoot, 'index.html');
      } else {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
    }

    sendFile(res, filePath, req.method);
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end('Internal Server Error');
  }
});

function localAddresses() {
  const addresses = [];
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const address of interfaces || []) {
      if (address.family === 'IPv4' && !address.internal) addresses.push(address.address);
    }
  }
  return addresses;
}

server.listen(port, host, () => {
  console.log('');
  console.log('球星卡show mobile server is running');
  console.log(`  Local: http://localhost:${port}`);
  for (const address of localAddresses()) {
    console.log(`  Phone: http://${address}:${port}`);
  }
  console.log('');
  console.log('Keep this window open while opening the app on your phone.');
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Set another port with: $env:PORT=5000; npm start`);
  } else {
    console.error(error);
  }
  process.exit(1);
});
