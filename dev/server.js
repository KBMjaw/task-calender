// Runs the app with sample data and no Google account: npm run demo
const http = require('http'), fs = require('fs'), path = require('path');
const createBackend = require('./gas-mock');
const Logic = require('../docs/logic');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const web = path.join(__dirname, '../docs');

function seed(b) {
  b.context.setup();
  const real = Date.now(), at = n => b.setNow(new Date(real - n * 86400000).toISOString());
  const { context } = b;
  context.setPassword_(context.rows_('Users')[0], 'admin123');
  const admin = b.call('login', { username: 'admin', password: 'admin123' }).data.token;
  const people = [['Priya', 'priya'], ['Karthik', 'karthik'], ['Divya', 'divya']];
  people.forEach(([name, username]) => b.call('createUser', { name, username, password: 'demo123' }, admin));
  const userIds = b.call('state', {}, admin).data.users.map(u => u.id);
  at(40);
  ['Open shop and check lights', 'Update stock register', 'Reply to customer calls', 'Clean work area', 'Send daily sales report']
    .forEach(title => b.call('addTask', { title, type: 'daily', userIds }, admin));
  ['Weekly stock count', 'Machine cleaning', 'Team meeting notes'].forEach(title => b.call('addTask', { title, type: 'weekly', userIds }, admin));
  ['Submit expense bills', 'Full stock audit'].forEach(title => b.call('addTask', { title, type: 'monthly', userIds }, admin));
  b.setNow(null);
  const { tasks, today, settings } = b.call('state', {}, admin).data;
  let n = 7;
  const random = () => (n = (n * 16807) % 2147483647) / 2147483647;
  tasks.forEach(t => {
    const seen = new Set();
    for (let d = Logic.addDays(today, -40); d <= today; d = Logic.addDays(d, 1)) {
      const period = Logic.periodOf(t.type, d);
      if (seen.has(period)) continue;
      seen.add(period);
      if (Logic.status(t, period, false, today, settings) !== 'off' && random() < (Logic.periodEnd(t.type, period) >= today ? 0.4 : 0.88)) {
        b.call('tick', { taskId: t.id, period, done: true }, admin);
      }
    }
  });
}

exports.start = (port, backend = createBackend()) => {
  if (!backend.logs.length) seed(backend);
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; }).on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(backend.post(body)));
      });
      return;
    }
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (name === '/config.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end("var API_URL = '/api';");
    const file = path.join(web, name === '/' ? 'index.html' : name);
    if (!file.startsWith(web + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain' }).end(fs.readFileSync(file));
  });
  return new Promise(ok => server.listen(port, '127.0.0.1', () => ok({ server, backend, url: `http://localhost:${server.address().port}` })));
};
if (require.main === module) {
  exports.start(Number(process.env.PORT) || 3000).then(({ url }) => console.log(`${url}\nAdmin: admin / admin123\nEmployee: priya / demo123`));
}
