(() => {
  'use strict';
  const WORKER = 'https://durak-games.kirill590kuragin590.workers.dev';
  const SUITS = ['♠','♣','♦','♥'];
  const ranks = {11:'J',12:'Q',13:'K',14:'A'};
  const clone = x => JSON.parse(JSON.stringify(x));
  const random = n => {
    const a = new Uint32Array(1), max = 2**32 - (2**32 % n);
    do { crypto.getRandomValues(a); } while (a[0] >= max);
    return a[0] % n;
  };
  const deckOf = size => SUITS.flatMap(s => Array.from({length:size/4}, (_,i) => {
    const r = i + (size===36 ? 6 : 2); return {id:s+r,s,r};
  }));
  const shuffle = a => { for(let i=a.length-1;i>0;i--){const j=random(i+1);[a[i],a[j]]=[a[j],a[i]];} return a; };
  const beats = (a,b,trump) => b.s===a.s ? b.r>a.r : b.s===trump && a.s!==trump;
  const clockwise = (players, after) => {const i=players.indexOf(after);return [...players.slice(i+1),...players.slice(0,i+1)];};
  const fail = msg => {throw new Error(msg);};
  const tell = (g,msg) => {g.event=msg;g.eventId=(g.eventId||0)+1;};
  function lobby(players,settings={mode:'throw',size:36}) {
    return {status:'lobby',players:[...players],settings:{...settings},eventId:0};
  }
  function startGame(players,settings) {
    if(players.length<2||players.length>4||new Set(players).size!==players.length) fail('Нужно 2–4 разных игрока.');
    if(!['throw','transfer'].includes(settings.mode)||![36,52].includes(settings.size)) fail('Неверные настройки.');
    const deck=shuffle(deckOf(settings.size)),hands=Object.fromEntries(players.map(p=>[p,[]]));
    for(let i=0;i<6;i++) for(const p of players) hands[p].push(deck.pop());
    const trumpCard=deck.pop(); deck.unshift(trumpCard);
    let first=players[0], lowest=Infinity;
    for(const p of players) for(const c of hands[p]) if(c.s===trumpCard.s&&c.r<lowest){first=p;lowest=c.r;}
    const g={...lobby(players,settings),status:'playing',id:crypto.randomUUID(),deck,hands,trumpCard,trump:trumpCard.s,discard:[],out:[],fool:null,round:0};
    newRound(g,first,clockwise(players,first)[0]); return g;
  }
  function newRound(g,attacker,defender) {
    g.round++;g.attacker=attacker;g.first=attacker;g.defender=defender;g.table=[];g.passed=[];g.phase='attack';
    g.limit=Math.min(g.round===1?5:6,g.hands[defender].length);
    tell(g,`${attacker} ходит, ${defender} отбивается.`);
  }
  const allCovered = g => g.table.length>0 && g.table.every(p=>p.beat);
  const attackers = g => g.players.filter(p=>p!==g.defender&&!g.out.includes(p));
  const nextActive = (g,p) => clockwise(g.players,p).find(n=>n!==p&&!g.out.includes(n));
  function transferTarget(g,p,c) {
    if(g.settings.mode!=='transfer'||g.phase!=='attack'||p!==g.defender||!g.table.length||g.table.some(x=>x.beat||x.card.r!==c.r)) return null;
    const n=nextActive(g,p), cap=g.round===1?5:6;
    return n&&g.table.length+1<=Math.min(cap,(g.hands?.[n]?.length??g.counts[n]))?n:null;
  }
  function options(g,p,c) {
    const o={attack:false,transfer:null,targets:[]};
    if(g.status!=='playing'||g.out.includes(p)||!c)return o;
    if(p===g.defender){
      if(g.phase==='attack'){
        o.transfer=transferTarget(g,p,c);
        o.targets=g.table.filter(x=>!x.beat&&beats(x.card,c,g.trump)).map(x=>x.card.id);
      }
    }else if(!g.passed.includes(p)&&g.table.length<g.limit){
      o.attack=g.table.length===0 ? p===g.attacker : g.table.some(x=>x.card.r===c.r||x.beat?.r===c.r);
    }
    return o;
  }
  const canPass=(g,p)=>g.status==='playing'&&attackers(g).includes(p)&&!g.passed.includes(p)&&g.table.length>0&&(g.phase==='take'||allCovered(g));
  const canTake=(g,p)=>g.status==='playing'&&p===g.defender&&g.phase==='attack'&&g.table.length>0;
  function settle(g,take){
    const defender=g.defender, cards=g.table.flatMap(x=>x.beat?[x.card,x.beat]:[x.card]);
    if(take)g.hands[defender].push(...cards);else g.discard.push(...cards);
    const order=[g.first,...clockwise(g.players,g.first).filter(p=>p!==g.first&&p!==defender)].filter(p=>p!==defender);
    order.push(defender);
    for(const p of order) if(!g.out.includes(p))while(g.hands[p].length<6&&g.deck.length)g.hands[p].push(g.deck.pop());
    if(!g.deck.length)for(const p of order)if(!g.out.includes(p)&&!g.hands[p].length)g.out.push(p);
    const remaining=g.players.filter(p=>!g.out.includes(p));
    g.table=[];g.passed=[];
    if(remaining.length<=1){g.status='ended';g.fool=remaining[0]||null;tell(g,g.fool?`${g.fool} — дурак!`:'Ничья!');return;}
    const first=!take&&remaining.includes(defender)?defender:nextActive(g,defender);
    newRound(g,first,nextActive(g,first));
    tell(g,`${take?defender+' забирает карты':'Бито!'} · ${first} ходит.`);
  }
  function advance(g){
    if(g.phase==='attack'&&allCovered(g)&&g.table.length===g.limit){settle(g,false);return;}
    if(g.table.length&&attackers(g).every(p=>g.passed.includes(p))){
      if(g.phase==='take')settle(g,true);else if(allCovered(g))settle(g,false);
    }
  }
  // Pure authoritative reducer: rejected moves never mutate the input.
  function reduce(old,p,a){
    if(!old||!a||!old.players.includes(p)||old.status!=='playing'||a.game!==old.id||a.round!==old.round||old.out.includes(p))fail('Ход устарел или недоступен.');
    const g=clone(old);
    if(a.type==='pass'){
      if(!canPass(g,p))fail('Пас сейчас недоступен.');g.passed.push(p);tell(g,`${p}: ${g.phase==='take'?'Пас':'Бито'}.`);
    }else if(a.type==='take'){
      if(!canTake(g,p))fail('Брать сейчас нельзя.');g.phase='take';g.passed=[];tell(g,`${p}: Беру. Можно докидывать.`);
    }else{
      const hand=g.hands[p],index=hand.findIndex(c=>c.id===a.card);if(index<0)fail('Этой карты нет в руке.');
      const c=hand[index],o=options(g,p,c);
      if(a.type==='attack'&&o.attack){g.table.push({card:c,beat:null,by:p});tell(g,`${p} подкидывает ${ranks[c.r]||c.r}${c.s}.`);}
      else if(a.type==='transfer'&&o.transfer){g.table.push({card:c,beat:null,by:p});g.attacker=p;g.defender=o.transfer;g.limit=Math.min(g.round===1?5:6,g.hands[o.transfer].length);g.passed=[];tell(g,`${p} переводит на ${o.transfer}.`);}
      else if(a.type==='defend'&&o.targets.includes(a.target)){g.table.find(x=>x.card.id===a.target).beat=c;tell(g,`${p} отбивает карту.`);}
      else fail('Эта карта не подходит для выбранного действия.');
      hand.splice(index,1);
    }
    advance(g);return g;
  }
  function view(g,p){
    const {hands,deck,discard,...rest}=g;
    return {...clone(rest),hand:clone(hands?.[p]||[]),counts:Object.fromEntries(g.players.map(n=>[n,hands?.[n]?.length||0])),deckCount:deck?.length||0,discardCount:discard?.length||0};
  }
  // VIP is a client-side convenience lock, not a server-side entitlement.
  const VIP_HASH = 'f06209c98d3ae6d93e004c5479686c48e8b027a22a1bf42f0948184b591ddd71';
  async function verifyVipCode(raw) {
    const data = new TextEncoder().encode('wmkrix_durak_v1:' + String(raw || '').trim());
    const buf = await crypto.subtle.digest('SHA-256', data);
    const hex = [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
    return hex === VIP_HASH;
  }

  const BOT_LEVELS={easy:'Лёгкий',medium:'Средний',hard:'Сложный'};
  const BOT_NAMES=['Бот Алекс','Бот Виктор','Бот Ева','Бот Макс'];
  const isBotLevel=level=>Object.hasOwn(BOT_LEVELS,level);
  const isTrump=(g,c)=>c.s===g.trump;
  const rankCount=(hand,c)=>hand.filter(x=>x.r===c.r).length;
  const lowest=(g,a,b)=>Number(isTrump(g,a))-Number(isTrump(g,b))||a.r-b.r;
  const move=(g,type,c,target)=>({type,card:c?.id,target,game:g.id,round:g.round});

  // Only public/own cards and hand sizes are used to infer unseen cards.
  function unseenCards(g,p){
    const known=new Set([...g.discard,...g.table.flatMap(x=>x.beat?[x.card,x.beat]:[x.card]),...g.hands[p]].map(c=>c.id));
    if(g.deck.length)known.add(g.trumpCard.id); // face-up trump is in the deck, not a rival's hand
    return deckOf(g.settings.size).filter(c=>!known.has(c.id));
  }
  function cannotBeatChance(g,c,target,unseen){
    const n=unseen.length,k=Math.min(n,g.hands[target].length);
    const threats=unseen.filter(x=>beats(c,x,g.trump)).length;
    if(!n||!threats)return 1;
    // Hypergeometric probability that a hand of size k contains no beating card.
    let chance=1;
    for(let i=0;i<k;i++){if(n-threats-i<=0)return 0;chance*=(n-threats-i)/(n-i);}
    return chance;
  }
  function defenseCost(g,c,attack,unseen){
    // Prefer cheap same-suit cards, reserving scarce/high trump for later.
    const trump=isTrump(g,c),rank=c.r;
    const higher=unseen.filter(x=>beats(c,x,g.trump)).length;
    let cost=rank+(trump?19:0)+(rank>11?4:0);
    if(trump&&rank>=13)cost+=g.deck.length?27:12;
    if(g.deck.length&&trump&&!isTrump(g,attack)&&attack.r<=10)cost+=9;
    if(!g.deck.length&&trump)cost+=higher===0?15:5;
    return cost;
  }
  function defensePlan(g,p,unseen){
    const targets=g.table.filter(x=>!x.beat).map(x=>x.card),hand=g.hands[p];
    // Minimum-cost matching, O(hand size * 2^6 * 6); a card cannot cover two attacks.
    const full=(1<<targets.length)-1;
    let dp=Array(1<<targets.length).fill(null);dp[0]={cost:0,pairs:[]};
    for(const c of hand){
      const next=dp.slice(),legal=options(g,p,c).targets;
      for(let mask=0;mask<=full;mask++)if(dp[mask]){
        for(let j=0;j<targets.length;j++)if(!(mask&(1<<j))&&legal.includes(targets[j].id)){
          const m=mask|(1<<j),cost=dp[mask].cost+defenseCost(g,c,targets[j],unseen);
          if(!next[m]||cost<next[m].cost)next[m]={cost,pairs:[...dp[mask].pairs,{c,target:targets[j]}]};
        }
      }
      dp=next;
    }
    return dp[full];
  }
  function chooseBotAction(g,p,level='easy'){
    if(g.status!=='playing'||g.out.includes(p)||!g.hands[p])return null;
    const hand=g.hands[p],legal=hand.map(c=>({c,o:options(g,p,c)}));
    const pass=()=>canPass(g,p)?move(g,'pass'):null;
    const take=()=>canTake(g,p)?move(g,'take'):null;
    const hard=level==='hard',medium=level==='medium';
    const unseen=hard?unseenCards(g,p):[];
    if(p===g.defender){
      if(g.phase!=='attack'||!g.table.some(x=>!x.beat))return null;
      const transfers=legal.filter(x=>x.o.transfer).sort((a,b)=>lowest(g,a.c,b.c));
      if(medium){
        const t=transfers.find(x=>!isTrump(g,x.c));if(t)return move(g,'transfer',t.c);
      }
      if(hard){
        const plan=defensePlan(g,p,unseen),t=transfers[0];
        if(t){
          const target=t.o.transfer;
          const pressure=[...g.table.map(x=>x.card),t.c].reduce((sum,c)=>sum+cannotBeatChance(g,c,target,unseen),0);
          const weak=pressure>=0.8||g.hands[target].length<=g.table.length+2;
          const expensive=!plan||plan.cost>targetsCost(g,plan.pairs.length);
          const finishes=!g.deck.length&&plan&&plan.pairs.length===hand.length;
          if(!finishes&&(!plan||(!isTrump(g,t.c)&&(g.deck.length?expensive:weak))||(!g.deck.length&&hand.length===1)))return move(g,'transfer',t.c);
        }
        if(!plan)return take();
        if(g.deck.length){
          const senior=plan.pairs.filter(x=>isTrump(g,x.c)&&x.c.r>=12);
          if(senior.length>=2||senior.some(x=>x.c.r>=13&&!isTrump(g,x.target)&&x.target.r<=10))return take();
        }
        const pair=plan.pairs[0];return pair?move(g,'defend',pair.c,pair.target.id):null;
      }
      const defense=legal.filter(x=>x.o.targets.length);
      if(!defense.length)return take();
      if(medium)defense.sort((a,b)=>lowest(g,a.c,b.c));
      const x=defense[0];return move(g,'defend',x.c,x.o.targets[0]);
    }
    let attacks=legal.filter(x=>x.o.attack).map(x=>x.c);
    if(!attacks.length)return pass();
    if(level==='easy'){
      const nonTrump=attacks.filter(c=>!isTrump(g,c));if(nonTrump.length)attacks=nonTrump;
      return move(g,'attack',attacks[random(attacks.length)]);
    }
    if(medium){
      if(g.table.length&&g.deck.length>8){attacks=attacks.filter(c=>!isTrump(g,c));if(!attacks.length)return pass();}
      attacks.sort((a,b)=>Number(isTrump(g,a))-Number(isTrump(g,b))||(a.r-(rankCount(hand,a)>1?2:0))-(b.r-(rankCount(hand,b)>1?2:0))||a.r-b.r);
      return move(g,'attack',attacks[0]);
    }
    if(g.deck.length){
      if(g.table.length){
        attacks=attacks.filter(c=>!isTrump(g,c)||(g.deck.length<=6&&c.r<=10));
        if(!attacks.length)return pass();
      }
      attacks.sort((a,b)=>Number(isTrump(g,a))-Number(isTrump(g,b))||(a.r-(rankCount(hand,a)>1?3:0))-(b.r-(rankCount(hand,b)>1?3:0))||a.r-b.r);
    }else{
      const score=c=>{
        const chance=cannotBeatChance(g,c,g.defender,unseen);
        const reserve=isTrump(g,c)?(hand.length>1?15+(c.r>=12?8:0):0):0;
        const paired=rankCount(hand,c)>1?4:0;
        return chance*40+paired-reserve-c.r*.5;
      };
      attacks.sort((a,b)=>score(b)-score(a)||lowest(g,a,b));
      if(g.table.length&&g.phase!=='take'&&isTrump(g,attacks[0])&&attacks[0].r>=12&&hand.length>1&&canPass(g,p)&&cannotBeatChance(g,attacks[0],g.defender,unseen)<.9)return pass();
    }
    return move(g,'attack',attacks[0]);
  }
  const targetsCost=(g,count)=>count*(g.deck.length>8?16:22);
  if(typeof module!=='undefined'&&module.exports){module.exports={deckOf,startGame,options,reduce,beats,view,canPass,canTake,lobby,chooseBotAction,verifyVipCode};return;}

  const $=id=>document.getElementById(id), el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  let ws=null,host=false,me='',owner='',room='',members=[],model=null,current=null,keys=new Map(),pair=null,pub='',queue=Promise.resolve(),epoch=0,rev=0,seen=0,selected=null,toastTimer,connectionTimer,busy=false;
  let offline=false,bots=[],vip=false,botTimer=null,preferredBotLevel='easy';
  try{vip=localStorage.getItem('wmkrix_durak_vip')==='1';}catch(_){}
  const online=()=>ws?.readyState===WebSocket.OPEN;
  const roster=()=>[...members,...bots.map(b=>b.name)];
  const botLevels=()=>Object.fromEntries(bots.map(b=>[b.name,b.level]));
  const withBots=g=>({...g,botLevels:botLevels()});
  const activeSession=()=>offline||!!ws;
  function uniqueBotName(used){
    const n=BOT_NAMES.find(name=>!used.includes(name));if(n)return n;
    let i=1;while(used.includes('Бот '+i))i++;return 'Бот '+i;
  }
  function fitBots(){
    bots=bots.slice(0,Math.max(0,4-members.length));
    const used=[...members,...bots.map(b=>b.name)];
    for(const b of bots)if(members.includes(b.name)){b.name=uniqueBotName(used);used.push(b.name);}
  }
  function refreshLobby(){
    model=withBots(lobby(roster(),model?.settings));
  }
  function fillDifficulty(select,value){
    select.replaceChildren(...Object.entries(BOT_LEVELS).map(([level,label])=>{
      const option=el('option','',label+(!vip&&level!=='easy'?' 🔒':''));option.value=level;return option;
    }));
    select.value=isBotLevel(value)?value:'easy';
  }
  function requestVip(){
    if(vip){toast('VIP-доступ уже активирован.');return;}
    if(!$('vipDialog').open){$('vipCode').value='';$('vipError').textContent='';$('vipDialog').showModal();$('vipCode').focus();}
  }
  function renderVip(){
    $('vipKey').classList.toggle('active',vip);$('vipKey').textContent=vip?'🔑 VIP':'🔑';
    $('vipKey').setAttribute('aria-label',vip?'VIP-доступ активирован':'Активировать VIP');
    $('addBot').textContent=(vip?'':'🔒 ')+'+ Добавить бота';
    fillDifficulty($('botDifficulty'),preferredBotLevel);
  }
  function authorizedLevel(level){if(!isBotLevel(level))return false;if(level!=='easy'&&!vip){requestVip();return false;}return true;}
  function stopBotTurn(){clearTimeout(botTimer);botTimer=null;}
  function scheduleBotTurn(){
    stopBotTurn();
    if(!host||!model||model.status!=='playing'||!bots.length)return;
    const snapshot=model,e=epoch;
    const order=[model.defender,model.attacker,...clockwise(model.players,model.attacker)];
    let planned=null;
    for(const name of new Set(order)){
      const bot=bots.find(b=>b.name===name);if(!bot)continue;
      const a=chooseBotAction(model,name,bot.level);if(a){planned={name,a};break;}
    }
    if(!planned)return;
    botTimer=setTimeout(()=>{
      botTimer=null;
      if(e!==epoch||!host||model!==snapshot)return;
      serial(async activeEpoch=>{
        if(activeEpoch!==e||!host||model!==snapshot)return;
        model=reduce(model,planned.name,planned.a);
        await publish(activeEpoch);
      });
    },650+random(451));
  }
  function addLocalBot(level='easy'){bots.push({name:uniqueBotName(roster()),level});}
  function changeBots(fn){
    if(!host)return;
    serial(async e=>{
      if(model?.status!=='lobby')return;
      fn();fitBots();refreshLobby();await publish(e);
    });
  }
  function setBotCount(){
    if(!offline||!host)return;
    const count=Number($('botCount').value);
    if(![1,2,3].includes(count))return;
    changeBots(()=>{while(bots.length<count)addLocalBot();bots=bots.slice(0,count);});
  }
  function setBotLevel(name,level){
    if(!authorizedLevel(level)){render();return;}
    changeBots(()=>{const bot=bots.find(b=>b.name===name);if(bot)bot.level=level;});
  }
  function addOnlineBot(){
    if(offline||!host)return;
    if(!vip){requestVip();return;}
    changeBots(()=>{if(roster().length<4&&vip)addLocalBot(preferredBotLevel);});
  }
  function removeOnlineBot(name){
    if(offline||!host)return;
    changeBots(()=>{bots=bots.filter(b=>b.name!==name);});
  }
  function enterOffline(){
    if(busy||activeSession())return;
    me=$('nickname').value.trim().replace(/\s+/g,' ')||'Картёжник';
    if(!validNickname(me)){$('entryError').textContent='Введите никнейм от 2 до 18 символов.';return;}
    if(!crypto.randomUUID){$('entryError').textContent='Откройте игру по HTTPS в современном браузере.';return;}
    try{localStorage.setItem('wmkrix_name',me);}catch(_){}
    ++epoch;offline=true;host=true;owner=me;room='';members=[me];bots=[];addLocalBot();
    $('entryError').textContent='';connection('Офлайн · Боты');refreshLobby();publish();
  }
  const validNickname=name=>name.length>=2&&name.length<=18&&!/[\u0000-\u001f<>]/.test(name);
  const toast=msg=>{$('toast').textContent=msg;$('toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('show'),3200);};
  const connection=(text,ok=false)=>{$('connection').textContent=text;$('connection').classList.toggle('online',ok);};
  const screen=id=>{for(const x of ['entry','lobby','game'])$(x).hidden=x!==id;if(id!=='game'&&$('results').open)$('results').close();};
  const invite=()=>{const u=new URL(location.href);u.search='';u.hash='';u.searchParams.set('room',room);return u.href;};
  const code=x=>String(x||'').trim().toUpperCase();
  const validCode=x=>/^[A-Z0-9]{4}$/.test(x);
  const send=data=>{if(!online())return false;ws.send(JSON.stringify(data));return true;};
  const b64=a=>btoa(String.fromCharCode(...new Uint8Array(a)));
  const un64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  async function keyFor(raw){const remote=await crypto.subtle.importKey('raw',un64(raw),{name:'ECDH',namedCurve:'P-256'},false,[]);return crypto.subtle.deriveKey({name:'ECDH',public:remote},pair.privateKey,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
  async function seal(key,data){const iv=crypto.getRandomValues(new Uint8Array(12));const body=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(JSON.stringify(data)));return {iv:b64(iv),body:b64(body)};}
  async function unseal(key,m){const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(m.iv)},key,un64(m.body));return JSON.parse(new TextDecoder().decode(data));}
  function serial(fn){const e=epoch;queue=queue.then(async()=>{if(e!==epoch)return;await fn(e);}).catch(err=>{if(e===epoch)toast(err.message||'Ошибка синхронизации.');});}
  function sameMembers(a,b){return a.length===b.length&&a.every((n,i)=>n===b[i]);}
  async function publish(e=epoch){
    if(!host||!model||e!==epoch)return;
    const version=++rev;apply(view(model,me));
    if(!offline)for(const n of members){if(n===me||!keys.has(n))continue;const data=await seal(keys.get(n),{version,state:view(model,n)});if(e!==epoch)return;send({type:'snapshot',to:n,...data});}
    if(e===epoch)scheduleBotTurn();
  }
  function apply(state){
    const prev=current;current=state;
    if(!prev||prev.id!==state.id||prev.round!==state.round||!state.hand.some(c=>c.id===selected))selected=null;
    if(state.event&&(!prev||prev.id!==state.id||prev.eventId!==state.eventId))toast(state.event);
    render();
  }
  function leave(reason=''){
    epoch++;stopBotTurn();clearTimeout(connectionTimer);const old=ws;ws=null;if(old)try{old.close(1000,'leave');}catch(_){}
    host=false;offline=false;bots=[];room='';owner='';members=[];model=null;current=null;selected=null;keys.clear();pair=null;pub='';rev=seen=0;queue=Promise.resolve();busy=false;
    if($('vipDialog').open)$('vipDialog').close();$('create').disabled=false;$('join').disabled=false;$('offline').disabled=false;connection('Не подключено');screen('entry');$('entryError').textContent=reason;
    const u=new URL(location.href);u.searchParams.delete('room');try{history.replaceState(null,'',u);}catch(_){}
  }
  async function receive(m,e){
    if(!m||typeof m!=='object')return;
    // The Worker adds sender to relayed packets, not to its own system events.
    if(m.type==='system'&&!Object.hasOwn(m,'sender')&&Array.isArray(m.players)){
      const list=m.players.map(String);if(!list.includes(me)||new Set(list).size!==list.length){leave('Никнеймы должны быть уникальными. Подключитесь заново.');return;}
      if(!owner)owner=host?me:list[0];
      if((host&&list[0]!==me)||(!host&&(list[0]===me||!list.includes(owner)))){leave(host?'Код занят, создайте новую комнату.':'Комната не найдена или хост вышел.');return;}
      const changed=!sameMembers(members,list);members=list;clearTimeout(connectionTimer);if(m.message)toast(m.message);
      if(host){for(const n of keys.keys())if(!list.includes(n))keys.delete(n);
        if(changed||!model){const interrupted=model&&model.status!=='lobby';stopBotTurn();fitBots();refreshLobby();if(interrupted)tell(model,'Состав изменился. Начните новую партию.');await publish(e);}
      }else if(changed&&current&&!sameMembers(current.players.filter(n=>!Object.hasOwn(current.botLevels||{},n)),list)){current=null;screen('lobby');}
      render();return;
    }
    if(!members.includes(m.sender)||m.sender===me)return;
    if(m.type==='hello'&&host&&typeof m.pub==='string'){
      const key=await keyFor(m.pub);if(e!==epoch)return;keys.set(m.sender,key);send({type:'welcome',to:m.sender,pub});await publish(e);return;
    }
    if(!host&&m.sender===owner&&m.to===me){
      if(m.type==='welcome'){const key=await keyFor(m.pub);if(e===epoch)keys.set(owner,key);return;}
      if(m.type==='snapshot'&&keys.has(owner)){const data=await unseal(keys.get(owner),m);if(e!==epoch||data.version<=seen)return;seen=data.version;apply(data.state);return;}
      if(m.type==='reject'){toast(String(m.message));return;}
    }
    if(host&&m.type==='intent'&&keys.has(m.sender)){
      try{model=reduce(model,m.sender,m.action);await publish(e);}catch(err){if(e===epoch)send({type:'reject',to:m.sender,message:err.message});}
    }
  }
  async function enter(create){
    if(busy||activeSession())return;me=$('nickname').value.trim().replace(/\s+/g,' ');
    if(!validNickname(me)){ $('entryError').textContent='Введите никнейм от 2 до 18 символов.';return;}
    room=code($('roomInput').value);if(!create&&!validCode(room)){$('entryError').textContent='Введите код из четырёх букв или цифр.';return;}
    try{localStorage.setItem('wmkrix_name',me);}catch(_){}
    busy=true;host=create;owner=create?me:'';const e=++epoch;$('entryError').textContent='';$('create').disabled=$('join').disabled=$('offline').disabled=true;connection('Подключение…');
    try{
      if(!crypto.subtle||!crypto.randomUUID)fail('Откройте игру по HTTPS в современном браузере.');
      if(create){const r=await fetch(WORKER+'/create',{cache:'no-store',signal:AbortSignal.timeout(12000)});if(!r.ok)fail('Worker: HTTP '+r.status);room=code((await r.json()).roomId);if(!validCode(room))fail('Worker вернул неверный код.');}
      if(e!==epoch)return;
      pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);if(e!==epoch)return;
      pub=b64(await crypto.subtle.exportKey('raw',pair.publicKey));if(e!==epoch)return;
      const url=new URL(WORKER+'/ws');url.protocol='wss:';url.searchParams.set('room',room);url.searchParams.set('name',me);
      const socket=new WebSocket(url);ws=socket;screen('lobby');render();
      connectionTimer=setTimeout(()=>{if(e===epoch)leave('Сервер не подтвердил подключение.');},15000);
      socket.onopen=()=>{if(e!==epoch)return;connection('На связи',true);try{history.replaceState(null,'',invite());}catch(_){}if(!host)send({type:'hello',pub});};
      socket.onmessage=ev=>{if(e!==epoch)return;let m;try{m=JSON.parse(ev.data);}catch(_){return;}serial(()=>receive(m,e));};
      socket.onerror=()=>{if(e===epoch)toast('Ошибка соединения с Worker.');};
      socket.onclose=()=>{if(e===epoch)leave('Соединение закрыто. Проверьте код, свободные места и доступность Worker.');};
    }catch(err){if(e===epoch)leave('Не удалось подключиться: '+err.message);}
  }
  function action(type,card,target){
    if(!current||(!offline&&!online()))return;const a={type,card,target,game:current.id,round:current.round};selected=null;
    if(host)serial(async e=>{model=reduce(model,me,a);await publish(e);});else send({type:'intent',action:a});render();
  }
  function start(){if(!host)return;serial(async e=>{const names=roster();if(!model||!['lobby','ended'].includes(model.status)||names.length<2||names.length>4||(!offline&&(!online()||members.some(n=>n!==me&&!keys.has(n)))))fail('Ожидаем подключения игроков.');model=withBots(startGame(names,model.settings));await publish(e);});}
  function changeSettings(){if(!host)return;const settings={mode:$('mode').value,size:Number($('size').value)};serial(async e=>{if(model?.status==='lobby'){model.settings=settings;await publish(e);}});}
  function cardNode(c,click,extra=''){
    const n=el(click?'button':'div','card '+(['♦','♥'].includes(c.s)?'red ':'')+extra);if(click){n.type='button';n.onclick=click;}
    const label=(ranks[c.r]||c.r)+c.s;n.setAttribute('aria-label',label);const corner=()=>{const x=el('span','corner',ranks[c.r]||c.r);x.append(el('span','',c.s));return x;};
    const bottom=corner();bottom.classList.add('bottom');n.append(corner(),el('span','center',c.s),bottom);return n;
  }
  function playerStatus(g,p){if(g.out.includes(p))return 'Победитель';if(g.status==='ended')return p===g.fool?'Дурак':'Победитель';if(g.passed.includes(p))return 'Пас';if(p===g.defender)return g.phase==='take'?'Беру':'Отбивается';if(p===g.attacker)return 'Ходит';return g.table.length?'Подкидывает':'Ожидает';}
  function render(){
    if(!activeSession())return;const g=current;
    if(!g||g.status==='lobby'){
      screen('lobby');$('lobbyMode').textContent=offline?'ОФЛАЙН · ИГРА С БОТАМИ':'PRIVATE ROOM';$('roomCard').hidden=offline;
      if(!offline){$('roomCode').textContent=room;$('invite').value=invite();}
      const names=host?roster():g?.players||members,levels=host?botLevels():g?.botLevels||{};
      $('playerCount').textContent=names.length+' / 4';
      $('players').replaceChildren(...names.map(p=>{
        const li=el('li'),tools=el('div','player-tools');li.append(el('strong','',p+(p===me?' (вы)':'')),tools);
        if(Object.hasOwn(levels,p)){
          const level=levels[p];tools.append(el('span','pill',BOT_LEVELS[level]||'Бот'));
          if(host&&offline){
            const select=el('select');select.setAttribute('aria-label','Сложность: '+p);fillDifficulty(select,level);
            select.onchange=()=>setBotLevel(p,select.value);tools.append(select);
          }
          if(host&&!offline){
            const remove=el('button','remove-bot','×');remove.type='button';remove.setAttribute('aria-label','Удалить '+p);remove.onclick=()=>removeOnlineBot(p);tools.append(remove);
          }
        }else tools.append(el('span','pill',p===owner?(offline?'Игрок':'Хост'):host&&!keys.has(p)?'Подключается':'В комнате'));
        return li;
      }));
      $('offlineBots').hidden=!offline;$('botCount').value=String(bots.length);
      $('onlineBots').hidden=offline||!host||!g||names.length>=4;
      $('mode').value=g?.settings.mode||'throw';$('size').value=g?.settings.size||36;$('mode').disabled=$('size').disabled=!host||!g;
      const ready=host&&g&&names.length>=2&&names.length<=4&&(offline||(online()&&members.every(p=>p===me||keys.has(p))));$('start').disabled=!ready;
      $('lobbyHint').textContent=host?(ready?'Все готовы. Можно начинать.':'Ожидаем минимум двух подключённых игроков.'):(g?'Настройки выбирает хост.':'Получаем состояние от хоста…');return;
    }
    screen('game');$('gameRoom').textContent=offline?'ОФЛАЙН':room;
    $('status').textContent=g.status==='ended'?'Партия завершена':`${g.attacker} ходит · ${g.defender} ${g.phase==='take'?'берёт':'отбивается'}`;
    $('stats').textContent=`Раунд ${g.round} · Лимит ${g.round===1?5:6} (${g.table.length}/${g.limit}) · Отбой ${g.discardCount}`;
    const deck=el('div','stackback');$('deck').replaceChildren(...(g.deckCount?[deck,cardNode(g.trumpCard)]:[]),el('span','',`Колода: ${g.deckCount} · Козырь ${g.trump}`));
    const opponents=clockwise(g.players,me).filter(p=>p!==me).map(p=>{const seat=el('div','seat '+(p===g.attacker?'active':p===g.defender?'defender':''));const backs=el('div','backs');for(let i=0;i<Math.min(g.counts[p],6);i++)backs.append(el('i'));seat.append(el('strong','',p),backs,el('small','',`${g.counts[p]} карт · ${playerStatus(g,p)}`));return seat;});$('opponents').replaceChildren(...opponents);
    $('selfInfo').replaceChildren(el('strong','',me+' · '+playerStatus(g,me)),el('small','',g.hand.length+' карт'));
    const chosen=g.hand.find(c=>c.id===selected),o=options(g,me,chosen);
    $('battle').replaceChildren(...(g.table.length?g.table.map(x=>{const n=el('div','pair'),target=o.targets.includes(x.card.id);n.append(cardNode(x.card,target?()=>action('defend',chosen.id,x.card.id):null,target?'target':''));if(x.beat)n.append(cardNode(x.beat,null,'cover'));return n;}):[el('div','empty','♠  Зона боя · Ожидание первой карты')]));
    const sorted=[...g.hand].sort((a,b)=>(a.s===g.trump)-(b.s===g.trump)||SUITS.indexOf(a.s)-SUITS.indexOf(b.s)||a.r-b.r);
    $('hand').replaceChildren(...sorted.map(c=>{const x=options(g,me,c),legal=x.attack||x.transfer||x.targets.length;const n=cardNode(c,()=>clickCard(c),`${legal?'playable':''} ${c.id===selected?'selected':''}`);n.disabled=!legal;return n;}));
    $('pass').disabled=!canPass(g,me);$('take').disabled=!canTake(g,me);$('transfer').hidden=!o.transfer;$('defend').hidden=!(o.transfer&&o.targets.length);$('cancel').hidden=!chosen;
    $('transfer').disabled=!o.transfer;$('defend').disabled=!o.targets.length;
    $('hint').textContent=g.status==='ended'?'Партия окончена.':chosen?(o.transfer&&o.targets.length?'Выберите: перевести или отбить.':'Выберите подсвеченную карту на столе.'):(g.out.includes(me)?'Вы вышли из игры.':me===g.defender?(g.phase==='take'?'Ожидайте, пока все атакующие скажут «Пас».':'Нажмите подходящую карту или «Беру».'):(g.passed.includes(me)?'Вы сказали «Пас».':g.table.length?'Подкидывайте совпадающие номиналы или нажмите «Пас», когда доступно.':'Первую карту выкладывает основной атакующий.'));
    if(g.status==='ended'){
      $('resultTitle').textContent=g.fool?`${g.fool} — дурак`:'Ничья';$('resultList').replaceChildren(...g.players.map(p=>{const li=el('li');li.append(el('strong','',p),el('span','pill',p===g.fool?'Дурак':'Победитель'));return li;}));$('replay').disabled=!host;$('replayHint').textContent=host?'Новая партия с теми же игроками.':'Ожидаем решения хоста.';if(!$('results').open)$('results').showModal();
    }else if($('results').open)$('results').close();
  }
  function clickCard(c){const o=options(current,me,c);if(o.attack){action('attack',c.id);return;}if(o.transfer&&!o.targets.length){action('transfer',c.id);return;}if(!o.transfer&&o.targets.length===1){action('defend',c.id,o.targets[0]);return;}selected=c.id;render();}
  $('vipKey').onclick=requestVip;$('vipClose').onclick=()=>$('vipDialog').close();
  $('vipDialog').addEventListener('close',()=>{$('vipCode').value='';$('vipError').textContent='';});
  $('vipForm').onsubmit=async event=>{
    event.preventDefault();if($('vipActivate').disabled)return;
    $('vipActivate').disabled=true;$('vipError').textContent='';
    try{
      if(!await verifyVipCode($('vipCode').value)){$('vipError').textContent='Неверный код доступа';return;}
      localStorage.setItem('wmkrix_durak_vip','1');vip=true;renderVip();render();
      $('vipDialog').close();toast('Код подтверждён! VIP-доступ открыт.');
    }catch(_){$('vipError').textContent='Не удалось проверить или сохранить код. Откройте игру по HTTPS и разрешите локальное хранилище.';}
    finally{$('vipActivate').disabled=false;}
  };
  $('offline').onclick=enterOffline;$('botCount').onchange=setBotCount;
  $('botDifficulty').onchange=()=>{const level=$('botDifficulty').value;if(authorizedLevel(level))preferredBotLevel=level;else $('botDifficulty').value=preferredBotLevel;};
  $('addBot').onclick=addOnlineBot;renderVip();
  $('create').onclick=()=>enter(true);$('joinForm').onsubmit=e=>{e.preventDefault();enter(false);};$('start').onclick=start;$('replay').onclick=start;
  $('mode').onchange=$('size').onchange=changeSettings;$('pass').onclick=()=>action('pass');$('take').onclick=()=>action('take');
  $('transfer').onclick=()=>{if(selected)action('transfer',selected);};$('defend').onclick=()=>{const o=options(current,me,current.hand.find(c=>c.id===selected));if(o.targets.length===1)action('defend',selected,o.targets[0]);else toast('Нажмите на карту атаки, которую хотите отбить.');};$('cancel').onclick=()=>{selected=null;render();};
  $('copy').onclick=async()=>{try{await navigator.clipboard.writeText(invite());toast('Ссылка скопирована.');}catch(_){$('invite').focus();$('invite').select();toast('Скопируйте выделенную ссылку.');}};
  document.querySelectorAll('[data-leave]').forEach(n=>n.onclick=()=>{if(!current||current.status!=='playing'||confirm('Выйти? Текущая партия будет остановлена.'))leave();});
  $('results').addEventListener('cancel',e=>e.preventDefault());
  $('roomInput').addEventListener('input',()=>{$('roomInput').value=code($('roomInput').value).replace(/[^A-Z0-9]/g,'').slice(0,4);});
  try{$('nickname').value=localStorage.getItem('wmkrix_name')||localStorage.getItem('wmkrix_durak_nickname')||'';}catch(_){}
  const initial=code(new URL(location.href).searchParams.get('room'));if(validCode(initial))$('roomInput').value=initial;
})();
