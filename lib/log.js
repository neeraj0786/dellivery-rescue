// JSON logs; phone numbers and emails are masked before anything is written.
const mask = (s) => String(s).replace(/(?<!\d)(\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g, '[PHONE]').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]');
const write = (level, msg, f = {}) => process.stdout.write(mask(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...f })) + '\n');
module.exports = { info: (m, f) => write('info', m, f), warn: (m, f) => write('warn', m, f), error: (m, f) => write('error', m, f), mask };
