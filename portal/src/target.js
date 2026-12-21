// 直す担当の「対象」：どのプロジェクトの、どこを直し、どこへ反映するか。切り替えはここ 1 か所にまとめる
import path from 'node:path';
import { NAME_RE, PORTAL_ID } from './projects.js';

// id から対象を返す。ポータルは今までの値、ほかは projects/<id>/src の Web アプリ。
// 名前が正しくなければ例外（パスやコマンドに使う前に、必ずここを通す）
export function fixTarget(id) {
  if (id === PORTAL_ID) {
    return { id, isApp: false, srcRel: 'portal/src', tag: `[${PORTAL_ID}]`, projectJsonRel: null };
  }
  if (typeof id !== 'string' || !NAME_RE.test(id)) {
    throw new Error('プロジェクトの名前が正しくありません');
  }
  return {
    id,
    isApp: true,
    srcRel: `projects/${id}/src`,
    tag: `[${id}]`,
    projectJsonRel: `projects/${id}/project.json`,
  };
}

// 版の置き場：ポータルは releasesDir、アプリは appReleasesDir/<id>
export function releasesDirFor(target, { releasesDir, appReleasesDir }) {
  return target.isApp ? path.join(appReleasesDir, target.id) : releasesDir;
}

// アプリの npm・試作に渡さない環境変数（Claude の合言葉）。claude を呼ぶときだけ残す
export function stripSecrets(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([k]) => k !== 'CLAUDE_CODE_OAUTH_TOKEN' && !k.startsWith('ANTHROPIC_'),
    ),
  );
}

// 試作に入れるサンプルデータ（seed.js）の決まり
const SEED_RULE =
  'src/seed.js を置き、APP_DATA_DIR にサンプルデータを入れる作りにしてください。' +
  'データを扱う機能を作ったり変えたりしたら、seed.js も合わせて直してください。' +
  'サンプルデータは作り物で、本物の個人情報は書かないでください。量はふだんの使い方で 1〜2 か月ぶん程度です。' +
  'seed.js は、置き場にデータがすでにあるときは何もしない（二重に入れない）ようにしてください。' +
  'seed.js が動くことを単体テストで確かめてください。';

// 外の AI や本物の入力が要る確かめの決まり（試作の「実行」で動く）
const TRY_RULE =
  '外の AI や本物の入力が要る確かめは、src/package.json の try に、結果を画面に出すだけで保存しない試し用コマンドとして書く。引数で画像の場所を受け取れるようにする。';

// 直す担当の決まり（system prompt）。ポータルの文は今のまま
export function agentSystem(target) {
  if (!target.isApp) {
    return (
      'あなたは直す担当です。portal/src の中だけ直してください。' +
      'ロジックを変えたら単体テストも直してください。' +
      '最後に npm test と npm run lint を通してください。' +
      '画面のボタン・見出しの文言は、common/rules.md の『画面の文言』に従ってください（一般的なアプリと同じ短い言葉。例：追加・削除・保存）。' +
      '何をしたかを日本語で 3 行以内で答えてください。'
    );
  }
  return (
    `あなたは直す担当です。${target.srcRel} の中だけ直してください（Web アプリです）。` +
    'Node の標準機能だけで作り、外の部品は足さないでください。' +
    'データは環境変数 APP_DATA_DIR の下だけに置いてください。' +
    'ログイン確認（portal-login.js と、app.js での使い方）は消さないでください。' +
    '本物の個人情報をテストやコードに書かないでください。' +
    SEED_RULE +
    TRY_RULE +
    'ロジックを変えたら単体テストも直してください。' +
    `最後に ${target.srcRel} で npm test と npm run lint を通してください。` +
    '画面のボタン・見出しの文言は、common/rules.md の『画面の文言』に従ってください（一般的なアプリと同じ短い言葉。例：追加・削除・保存）。' +
    '何をしたかを日本語で 3 行以内で答えてください。'
  );
}

// 直す担当への依頼文の「決まりごと」
export function agentRules(target) {
  if (!target.isApp) {
    return (
      '【決まりごと】\n' +
      '- 直してよいのは portal/src の中だけです。\n' +
      '- ロジックを変えたら、単体テストも直してください。\n' +
      '- 最後に portal/src で npm test と npm run lint を通してください。'
    );
  }
  return (
    '【決まりごと】\n' +
    `- 直してよいのは ${target.srcRel} の中だけです（project.json などは触らないでください）。\n` +
    '- Node の標準機能だけで作ってください。外の部品は足さないでください。\n' +
    '- データは環境変数 APP_DATA_DIR の下だけに置いてください。\n' +
    '- ログイン確認（portal-login.js）は消さないでください。\n' +
    '- 本物の個人情報を、テストやコードに書かないでください。\n' +
    `- ${SEED_RULE}\n` +
    `- ${TRY_RULE}\n` +
    '- ロジックを変えたら、単体テストも直してください。\n' +
    `- 最後に ${target.srcRel} で npm test と npm run lint を通してください。`
  );
}
