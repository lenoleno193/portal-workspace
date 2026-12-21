// 試作のときだけサンプルを入れる。APP_TRIAL が '1' のときだけ seed() を呼ぶ
import { seed } from './seed.js';

export const isTrial = (env = process.env) => env.APP_TRIAL === '1';

// 入れたら true、入れなかったら false
export async function seedIfTrial(dataDir, env = process.env) {
  if (!isTrial(env)) return false;
  return seed(dataDir);
}
