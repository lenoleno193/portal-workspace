import { listPage } from '../view.js';
const mk = (id, name, kind, amount, parentId, category) => ({
  id,
  name,
  kind,
  amount,
  date: '',
  category,
  memo: '',
  parentId,
});
const items = [
  mk('a', '給料', 'income', 1234567, null, '給料'),
  mk('b', '家賃', 'expense', 1500000, 'a', '住まい'),
];
process.stdout.write(
  listPage({ title: '家計簿', items }).replace('<script src="/client.js" defer></script>', ''),
);
