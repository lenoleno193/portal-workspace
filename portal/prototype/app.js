// 試作用の共通部品（見本データと画面の枠）。通信はしない。
var STATUS={
 g:{c:'p-g',t:'本番と同じ'},
 y:function(n){return {c:'p-y',t:'本番と違います・変更 '+n+' 件'}},
 b:{c:'p-b',t:'反映中'},
 r:{c:'p-r',t:'反映に失敗・前の版に戻しました'},
 n:{c:'p-n',t:'まだ本番にない・作成中'}
};
var PROJECTS={
 portal:{name:'ポータル',st:'b',kind:'Web',off:'作れる',
  who:'自分（持ち主）だけ',goal:'スマホから PM と相談して、プロジェクトを進められる',
  reuse:{k:'none',t:'既存のものはありません。home-portal（楽天ROOM の仕事用）とは別のアプリです。'},
  docs:[['設計書（見本）','1'],['調べたこと（見本）','2']],
  todos:[['試作の置き場を作る',0],['本番に反映の流れを作る',1],['状態の表示を作る',0]],
  rules:['ポータル自身の変更も、試作で確かめてから本番に反映する','壊れたときは自動で前の版に戻す'],
  chat:['反映を押しました。いま新しい版に入れ替えています。']},
 diary:{name:'日記のブログ',st:'g',kind:'Web',off:'作れる',
  who:'自分と、ブログを読む人',goal:'毎日の日記が自動で公開される',
  reuse:{k:'base',t:'既存の日記ブログを土台にして、作り変えています。'},
  docs:[['設計書（見本）','1']],todos:[['読みやすさの見直し',0],['公開時刻の確認',1]],
  rules:['公開前に自分で一度読む'],chat:['今は変更はありません。本番と同じです。']},
 dojo:{name:'新しい道場（仮）',st:'y',n:3,rec:true,kind:'Android のアプリ',off:'コードを書くまで（作業用の枝に置く）。組み立てと実機確認は家の PC',
  who:'自分（歩いて体を鍛えたい人）',goal:'歩数で成長するキャラを毎日見たくなる',
  reuse:{k:'part',t:'既存の歩数アプリから、歩数を数える部分だけを取り出して使います。'},
  docs:[['設計書（見本）','1'],['調べたこと（見本）','2']],todos:[['歩数の読み取りを確かめる',1],['キャラの絵を決める',0],['通知の文言',0]],
  rules:['知らせは結果と次の行動まで書く','数字は毎回、実機で確かめる'],chat:['3 件とも試作で確かめました。反映をおすすめします。']},
 read:{name:'読書の記録（見本）',st:'y',n:2,rec:false,kind:'Web',off:'作れる',
  who:'自分',goal:'読んだ本と感想を後から探せる',
  reuse:{k:'none',t:'既存のものはありません。ゼロから作ります。'},
  docs:[['設計書（見本）','1']],todos:[['保存の確認',0],['検索の見た目',0]],
  rules:['感想は短くてよい'],chat:['保存の確認がまだなので、反映は待つのがおすすめです。']},
 photo:{name:'写真整理ツール（見本）',st:'r',kind:'Windows の画面のアプリ（WPF など）',off:'コードを書くまで（作業用の枝に置く）。組み立てと実機確認は家の PC',
  who:'自分',goal:'写真が日付ごとに自動で整う',
  reuse:{k:'none',t:'既存のものはありません。'},
  docs:[['設計書（見本）','1']],todos:[['起動の確認を直す',0]],
  rules:['元の写真は消さない'],chat:['反映は失敗して前の版に戻しました。原因は起動後の確認で応答がなかったことです。']},
 kakei:{name:'家計のメモ（見本）',st:'n',kind:'Web',off:'作れる',
  who:'自分',goal:'月の出費がひと目で分かる',
  reuse:{k:'none',t:'まだ決めていません。PM と相談して決めます。'},
  docs:[['概要（見本）','1']],todos:[['誰が使うかを決める',0]],
  rules:['お金の数字は手で確かめる'],chat:['まだ作り始めたところです。']}
};
function pill(id){var p=PROJECTS[id],s=STATUS[p.st];if(typeof s==='function')s=s(p.n);return '<span class="pill '+s.c+'">'+s.t+'</span>';}
function qs(k){var m=new RegExp('[?&]'+k+'=([^&]*)').exec(location.search);return m?decodeURIComponent(m[1].replace(/\+/g,' ')):'';}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]});}
function here(){return location.pathname.split('/').pop()+location.search;}
(function(){
 var b=document.body,crumb=b.getAttribute('data-crumb')||'',noAsk=b.hasAttribute('data-noask'),login=b.hasAttribute('data-login');
 var h=document.createElement('header');h.className='top';
 h.innerHTML='<div class="in"><a href="'+(login?'index.html':'home.html')+'">開発ポータル</a><span class="env">開発用・試作</span><span class="sp"></span>'+(login?'':'<a class="out" href="index.html">ログアウト</a>');
 b.insertBefore(h,b.firstChild);
 if(crumb&&!login&&!noAsk){
  var p=qs('p'),ctx=crumb+(p&&PROJECTS[p]?'（'+PROJECTS[p].name+'）':'');
  var a=document.createElement('div');a.className='askbar';
  a.innerHTML='<div class="in"><small>いま見ている画面：<br>'+esc(ctx)+'</small><a class="btn pm" href="consult.html?from='+encodeURIComponent(ctx)+'&back='+encodeURIComponent(here())+(p?'&p='+p:'')+'">PM に相談</a></div>';
  b.appendChild(a);
 }
})();
// PM の返事（決まった文）。1.5 秒だけ「考え中」を出す。
var CANNED=[
 'ありがとうございます。いくつか教えてください。\n1. これを使うのは誰ですか？\n2. 何ができたら「成功」といえますか？\n分かる範囲で大丈夫です。',
 'いただいた内容で、概要の下書きを作りました（見本）。「誰が使うか」と「成功の形」を入れてあります。\n次は、既存のものを土台にするか、部分的に取り出すかを決めましょう。今回は部分的に取り出すほうがおすすめです。',
 'いまの画面の内容は把握しました。資料に書き戻して、やることリストに足しておきます（見本の返事です）。'
];
function Chat(box,key,seed,onUpdate){
 var list=JSON.parse(sessionStorage.getItem(key)||'null')||seed.slice(),n=list.filter(function(m){return m.w==='pm'}).length;
 function draw(think){
  box.innerHTML=list.map(function(m){return '<div class="msg '+m.w+'">'+(m.w==='pm'?'<small>PM</small>':'')+esc(m.t)+'</div>'}).join('')+(think?'<div class="msg pm think"><small>PM</small>考え中<span class="dots"></span></div>':'');
  sessionStorage.setItem(key,JSON.stringify(list));window.scrollTo(0,document.body.scrollHeight);
 }
 draw(false);
 return {send:function(t,done){
  list.push({w:'me',t:t});draw(true);
  setTimeout(function(){list.push({w:'pm',t:CANNED[Math.min(n++,CANNED.length-1)]});draw(false);if(done)done();},1500);
 },think:function(){draw(true)},reply:function(){setTimeout(function(){list.push({w:'pm',t:CANNED[Math.min(n++,CANNED.length-1)]});draw(false)},1500)}};
}
