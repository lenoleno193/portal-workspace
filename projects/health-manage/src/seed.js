// サンプルデータ（作り物）を APP_DATA_DIR に入れる。データがすでにあれば何もしない
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const SAMPLE = {
  appointments: [
    { date: '2026-11-05', time: '10:30', department: '内科', note: '定期の診察', fee: 1200 },
    { date: '2026-12-03', time: '09:00', department: '内科', note: '採血の結果説明', fee: 1500 },
    { date: '2027-01-14', time: '10:30', department: '内科', note: '定期の診察', fee: null },
  ],
  labResults: [
    {
      date: '2026-11-05',
      items: [
        {
          name: '総コレステロール',
          value: '212',
          unit: 'mg/dL',
          low: 120,
          high: 219,
          judgement: 'なし',
        },
        {
          name: 'LDL コレステロール',
          value: '145',
          unit: 'mg/dL',
          low: 60,
          high: 139,
          judgement: '高い',
        },
        {
          name: 'ヘモグロビン',
          value: '12.1',
          unit: 'g/dL',
          low: 12.2,
          high: 15.2,
          judgement: '低い',
        },
      ],
    },
    {
      date: '2026-12-03',
      items: [
        {
          name: '総コレステロール',
          value: '205',
          unit: 'mg/dL',
          low: 120,
          high: 219,
          judgement: 'なし',
        },
        {
          name: 'LDL コレステロール',
          value: '138',
          unit: 'mg/dL',
          low: 60,
          high: 139,
          judgement: 'なし',
        },
        {
          name: 'ヘモグロビン',
          value: '12.5',
          unit: 'g/dL',
          low: 12.2,
          high: 15.2,
          judgement: 'なし',
        },
      ],
    },
  ],
};

// 置き場に何かあれば入れない。入れたら true
export async function seed(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  if ((await readdir(dataDir)).length > 0) return false;
  await writeFile(path.join(dataDir, 'records.json'), JSON.stringify(SAMPLE, null, 2), {
    mode: 0o600,
  });
  return true;
}
