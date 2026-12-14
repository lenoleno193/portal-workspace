// 開発ポータルを起動する
import { createPortalServer } from './app.js';

const port = Number(process.env.PORT) || 8800;
const server = createPortalServer();
server.listen(port, '0.0.0.0', () => {
  console.log(`開発ポータルを起動しました：ポート ${port}`);
});
