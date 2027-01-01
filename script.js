/* SHMONEY 3.1.2 — local ledger; v1/v2 migration and v3 atomic snapshots. */
'use strict';
const $ = id => document.getElementById(id);
const STORAGE_KEY = 'shmoney-state-v2';
const LEGACY_BUDGET_KEY = /^shmoney-budget-(\d{4})-([1-9]|1[0-2])$/;
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;
const ACCOUNT_TYPES = ['Bank','Investment','Savings','Cash','E-Wallet'];
const POCKETS = {main:'Main Pocket',debit:'Debit',subscription:'Subscription',reserve:'BCA Reserve'};
const DEFAULT_ALLOCATIONS = {main:3500000,debit:400000,subscription:600000,reserve:500000};
const CATEGORIES = {
    expense:['Food & Drink','Transport','Shopping & Personal','Entertainment','Subscription','Others'],
    income:['Salary','Business & Freelance','Others']
};
const EXPENSE_ALIASES = new Map([['Personal Food','Food & Drink'],['Dining & Dating','Food & Drink'],['Coffee','Food & Drink'],['Fuel & Transport','Transport'],['Shopping','Shopping & Personal'],['Gym & Personal Needs','Shopping & Personal'],['Health','Shopping & Personal']]);
const INCOME_ALIASES = new Map([['Freelance','Business & Freelance'],['Business','Business & Freelance']]);
let state = null;
let lastSerialized = null;
let activeMonth = '';
let editingAccountId = null;
let toastTimer;

// Money, dates and validation
function formatRupiah(n) { const value = Math.floor(n); return (value < 0 ? '-' : '') + 'Rp' + Math.abs(value).toLocaleString('id-ID'); }
function parseMoneyText(value,allowBlank=false) {
    const raw=String(value??'').trim().replace(/^Rp\s*/i,'');
    if(!raw&&allowBlank)return 0;
    if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(raw))throw new Error('Use whole rupiah only, e.g. 70.950. No decimals or minus signs.');
    return checkMoney(Number(raw.replace(/\./g,'')));
}
function formatInput(input) {
    if(!input.value.trim())return;
    try{input.value=parseMoneyText(input.value).toLocaleString('id-ID');input.setCustomValidity?.('');}
    catch(e){input.setCustomValidity?.(e.message);}
}
function amountInput(input,allowZero=true,allowBlank=false) {
    const n=parseMoneyText(input.value,allowBlank);return checkMoney(n,allowZero);
}
function checkMoney(value, allowZero = true) {
    if (!Number.isSafeInteger(value) || value < 0 || (!allowZero && value === 0)) throw new Error('Invalid amount in data.');
    return value;
}
function legacyMoney(value) {
    if (typeof value === 'number') return checkMoney(value);
    if (typeof value !== 'string' || !/^\d*[.\d]*$/.test(value)) throw new Error('Invalid legacy amount.');
    return checkMoney(Number(value.replace(/\./g,'')));
}
function sumAmounts(values) { return values.reduce((sum,n) => checkMoney(sum + n),0); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function localDate(date = new Date()) {
    if (Number.isNaN(date.getTime())) throw new Error('Invalid date.');
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function validDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value+'T12:00:00');
    return !Number.isNaN(date.getTime()) && localDate(date) === value;
}
function monthNow() { return localDate().slice(0,7); }
function safeId(value) {
    if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || String(value).trim() === '') throw new Error('Invalid record ID.');
    return String(value);
}
function makeId() { return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now().toString(36)+'-'+Math.random().toString(36).slice(2); }
function recordObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function canonicalCategory(name,type) {
    const val=typeof name==='string'?name.trim().replace(/\s+/g,' '):'';
    if(type==='transfer')return 'Transfer';
    const key=val.toLowerCase();
    const aliases=type==='income'?INCOME_ALIASES:EXPENSE_ALIASES;
    for(const [old,canonical] of aliases)if(old.toLowerCase()===key)return canonical;
    return (CATEGORIES[type]||[]).find(c=>c.toLowerCase()===key)||val||'Others';
}
function isSavingsAccount(account) { return account.type === 'Investment' || account.type === 'Savings'; }
function normalizeLimits(raw = {}) {
    if (!recordObject(raw)) throw new Error('Invalid category limits.');
    const limits = new Map();
    for (const [name,value] of Object.entries(raw)) {
        if (!name.trim()) throw new Error('Invalid category name.');
        const limit = checkMoney(value);
        if (!limit) continue;
        const category = canonicalCategory(name,'expense');
        limits.set(category,checkMoney((limits.get(category)||0)+limit));
    }
    sumAmounts([...limits.values()]);
    return Object.fromEntries(limits);
}
function normalizeAllocations(raw) {
    if (!recordObject(raw)) throw new Error('Invalid budget allocation.');
    const allocations = {};
    for (const key of Object.keys(POCKETS)) allocations[key] = checkMoney(raw[key]);
    sumAmounts(Object.values(allocations));
    return allocations;
}
function normalizeV2State(raw) {
    if (!recordObject(raw) || raw.version !== 2 || !Array.isArray(raw.accounts) || !Array.isArray(raw.transactions) || !recordObject(raw.budgets)) throw new Error('Invalid SHMONEY data.');
    const ids = new Set();
    const accounts = raw.accounts.map(a => {
        if (!recordObject(a) || typeof a.name !== 'string' || !a.name.trim() || !ACCOUNT_TYPES.includes(a.type)) throw new Error('Invalid account.');
        const id = safeId(a.id);
        if (ids.has(id)) throw new Error('Duplicate account ID.');
        ids.add(id);
        return {id,name:a.name.trim(),type:a.type,balance:checkMoney(a.balance)};
    });
    sumAmounts(accounts.map(a => a.balance));
    const transactionIds = new Set();
    const transactions = raw.transactions.map(t => {
        if (!recordObject(t) || !['expense','income','transfer'].includes(t.type)) throw new Error('Invalid transaction.');
        const id = safeId(t.id);
        if (transactionIds.has(id)) throw new Error('Duplicate transaction ID.');
        transactionIds.add(id);
        const accountId = safeId(t.accountId);
        const destinationAccountId = t.type === 'transfer' ? safeId(t.destinationAccountId) : null;
        if (accountId === destinationAccountId) throw new Error('Invalid transfer.');
        if (typeof t.date !== 'string' || !Number.isFinite(Date.parse(t.date))) throw new Error('Invalid transaction date.');
        const day = t.day === undefined ? localDate(new Date(t.date)) : t.day;
        if (!validDay(day)) throw new Error('Invalid transaction day.');
        const pocket = t.type === 'expense' ? (t.pocket || 'main') : null;
        if (pocket !== null && !Object.hasOwn(POCKETS,pocket)) throw new Error('Invalid pocket.');
        return {id,type:t.type,pocket,accountId,accountName:typeof t.accountName === 'string' ? t.accountName : accounts.find(a => a.id===accountId)?.name || 'Archived account',destinationAccountId,destinationAccountName:t.type==='transfer' ? (typeof t.destinationAccountName==='string' ? t.destinationAccountName : accounts.find(a=>a.id===destinationAccountId)?.name || 'Archived account') : null,category:canonicalCategory(t.category,t.type),amount:checkMoney(t.amount,false),note:typeof t.note==='string' ? t.note : '',date:t.date,day};
    });
    const budgets = {};
    for (const [month,b] of Object.entries(raw.budgets)) {
        if (!MONTH_KEY.test(month) || !recordObject(b)) throw new Error('Invalid budget month.');
        budgets[month] = {allocations:normalizeAllocations(b.allocations),openingExpenses:checkMoney(b.openingExpenses ?? 0),categoryLimits:normalizeLimits(b.categoryLimits ?? {})};
    }
    const monthlyTotals = new Map();
    for (const t of transactions) {
        if (t.type === 'transfer') continue;
        const key = t.day.slice(0,7)+'-'+t.type;
        monthlyTotals.set(key,checkMoney((monthlyTotals.get(key)||0)+t.amount));
    }
    for (const [month,budget] of Object.entries(budgets)) checkMoney(budget.openingExpenses+(monthlyTotals.get(month+'-expense')||0));
    return {version:2,accounts,transactions,budgets};
}
function isLegacyKey(key) { return key==='shmoney-accounts'||key==='shmoney-transactions'||LEGACY_BUDGET_KEY.test(key); }
function legacyToState(entries) {
    if (!recordObject(entries)) throw new Error('Invalid legacy backup.');
    for (const [key,value] of Object.entries(entries)) if (!isLegacyKey(key)||typeof value !=='string') throw new Error('Invalid legacy backup entry.');
    const raw = {version:2,accounts:JSON.parse(entries['shmoney-accounts']??'[]'),transactions:JSON.parse(entries['shmoney-transactions']??'[]'),budgets:{}};
    const normalized = normalizeV2State(raw);
    for (const [key,value] of Object.entries(entries)) {
        const match = key.match(LEGACY_BUDGET_KEY); if (!match) continue;
        const month = match[1]+'-'+match[2].padStart(2,'0');
        const old = JSON.parse(value);
        if (!recordObject(old)) throw new Error('Invalid legacy budget.');
        const total = legacyMoney(old.monthlyBudget);
        const allocations = old.allocations ? normalizeAllocations(old.allocations) : total===5000000 ? {...DEFAULT_ALLOCATIONS} : {main:total,debit:0,subscription:0,reserve:0};
        const recorded = sumAmounts(normalized.transactions.filter(t=>t.type==='expense'&&t.day.startsWith(month+'-')).map(t=>t.amount));
        normalized.budgets[month] = {allocations,openingExpenses:Math.max(0,legacyMoney(old.totalExpenses)-recorded),categoryLimits:normalizeLimits(old.categoryLimits??{})};
    }
    return normalizeV2State(normalized);
}

const RECOVERY_KEY='shmoney-v3-before-restore';
const BACKUP_DATE_KEY='shmoney-v3-last-export';
const TRANSACTION_TYPES=['expense','income','transfer','refund','adjustment'];
const CONTEXTS=['personal','business'];
let editingTransactionId=null;
let formDay='';
let latestDay='';
let backupBusy=false;

function signedMoney(n){if(!Number.isSafeInteger(n))throw new Error('Amount is too large.');return n;}
function dayOne(month){return month+'-01';}
function monthDays(month){const [y,m]=month.split('-').map(Number);return new Date(y,m,0).getDate();}
function newTemplate(){return {allocations:{...DEFAULT_ALLOCATIONS},categoryLimits:{}};}
function normalizedTemplate(t){if(!recordObject(t))throw new Error('Invalid budget template.');return {allocations:normalizeAllocations(t.allocations),categoryLimits:normalizeLimits(t.categoryLimits??{})};}
function emptyState(){return {version:3,accounts:[],transactions:[],budgets:{},template:newTemplate(),customCategories:{expense:[],income:[]},nextSequence:1,trackingStart:localDate()};}
function normalizeBudget(b,month){
    if(!recordObject(b))throw new Error('Invalid budget.');
    const mode=b.mode??'full';
    const startDay=b.startDay??dayOne(month);
    if(!['full','prorated'].includes(mode)||!validDay(startDay)||startDay.slice(0,7)!==month)throw new Error('Invalid budget start.');
    return {...normalizedTemplate(b),openingExpenses:checkMoney(b.openingExpenses??0),mode,startDay,estimated:!!b.estimated};
}
function accountMap(d){return new Map(d.accounts.map(a=>[a.id,a]));}
function ledgerEffects(tx) {
    if(tx.recordOnly||tx.type==='adjustment')return [];
    if(tx.type==='expense')return [[tx.accountId,-tx.amount]];
    if(tx.type==='income'||tx.type==='refund')return [[tx.accountId,tx.amount]];
    if(tx.type==='transfer')return [[tx.accountId,-checkMoney(tx.amount+tx.fee)],[tx.destinationAccountId,tx.amount]];
    throw new Error('Invalid transaction type.');
}
// Entry order, rather than reporting date, determines balance reconciliation checkpoints.
// An adjustment sets an observed balance; correcting earlier entries cannot inflate that balance.
function rebuildBalances(d,verifyStored=false){
    const map=accountMap(d), balances=new Map(d.accounts.map(a=>[a.id,a.baseBalance]));
    for(const t of [...d.transactions].sort((a,b)=>a.sequence-b.sequence)){
        if(t.type==='adjustment'){
            const old=balances.get(t.accountId);
            t.adjustmentDelta=signedMoney(t.target-old);
            balances.set(t.accountId,t.target);
        }else{
            for(const [id,delta] of ledgerEffects(t)){
                if(!map.has(id))throw new Error('Transaction refers to a missing account.');
                balances.set(id,signedMoney(balances.get(id)+delta));
            }
        }
    }
    for(const a of d.accounts){
        const balance=balances.get(a.id);
        if(balance<0)throw new Error('Insufficient balance in '+a.name+'. Review later transactions or reconcile the balance.');
        checkMoney(balance);
        if(verifyStored&&a.balance!==balance)throw new Error('Stored balance does not match transaction history for '+a.name+'.');
        a.balance=balance;
        if(a.archived&&balance!==0)throw new Error('An archived account must have a zero balance: '+a.name+'.');
    }
    sumAmounts(d.accounts.map(a=>a.balance));
}
function normalizedV3(raw,{verifyBalances=false,rejectFuture=false}={}){
    if(!recordObject(raw)||raw.version!==3||!Array.isArray(raw.accounts)||!Array.isArray(raw.transactions)||!recordObject(raw.budgets)||!validDay(raw.trackingStart))throw new Error('Invalid SHMONEY v3 data.');
    const ids=new Set();
    const accounts=raw.accounts.map(a=>{
        if(!recordObject(a)||typeof a.name!=='string'||!a.name.trim()||!ACCOUNT_TYPES.includes(a.type)||!validDay(a.openedDay))throw new Error('Invalid account.');
        const id=safeId(a.id);if(ids.has(id))throw new Error('Duplicate account ID.');ids.add(id);
        return {id,name:a.name.trim(),type:a.type,baseBalance:signedMoney(a.baseBalance),balance:checkMoney(a.balance),openedDay:a.openedDay,archived:!!a.archived};
    });
    const tids=new Set(),seqs=new Set();
    const transactions=raw.transactions.map(t=>{
        if(!recordObject(t)||!TRANSACTION_TYPES.includes(t.type))throw new Error('Invalid transaction.');
        const id=safeId(t.id);if(tids.has(id))throw new Error('Duplicate transaction ID.');tids.add(id);
        const sequence=checkMoney(t.sequence,false);if(seqs.has(sequence))throw new Error('Duplicate ledger sequence.');seqs.add(sequence);
        const accountId=safeId(t.accountId),destinationAccountId=t.type==='transfer'?safeId(t.destinationAccountId):null;
        if(!ids.has(accountId)||(destinationAccountId!==null&&!ids.has(destinationAccountId)))throw new Error('Transaction refers to a missing account.');
        if(destinationAccountId===accountId)throw new Error('Transfer destination equals source.');
        if(!validDay(t.day)||typeof t.date!=='string'||!Number.isFinite(Date.parse(t.date))||(rejectFuture&&t.day>localDate()))throw new Error('Invalid or future transaction date.');
        const context=t.context??'personal';if(!CONTEXTS.includes(context))throw new Error('Invalid transaction context.');
        const pocket=t.type==='expense'?t.pocket:null;
        const fee=t.type==='transfer'?checkMoney(t.fee??0):0;
        const feePocket=t.type==='transfer'&&fee>0?t.feePocket??'main':null;
        if((pocket!==null&&!Object.hasOwn(POCKETS,pocket))||(feePocket!==null&&!Object.hasOwn(POCKETS,feePocket)))throw new Error('Invalid budget pocket.');
        if(t.type==='expense'&&pocket===null)throw new Error('Missing budget pocket.');
        if(t.type==='transfer')checkMoney(checkMoney(t.amount,false)+fee);
        return {id,sequence,type:t.type,accountId,destinationAccountId,amount:t.type==='adjustment'?0:checkMoney(t.amount,false),day:t.day,date:t.date,context,pocket,fee,feePocket,recordOnly:t.type!=='adjustment'&&!!t.recordOnly,category:t.type==='adjustment'?'Balance Adjustment':t.type==='refund'?'Refund':canonicalCategory(t.category,t.type),note:typeof t.note==='string'?t.note:'',refundOf:t.type==='refund'?safeId(t.refundOf):null,target:t.type==='adjustment'?checkMoney(t.target):null};
    });
    const byId=new Map(transactions.map(t=>[t.id,t]));
    const refunded=new Map();
    for(const t of transactions.filter(t=>t.type==='refund')){
        const original=byId.get(t.refundOf);
        if(!original||original.type!=='expense'||t.day<original.day||t.sequence<=original.sequence)throw new Error('Refund must refer to an earlier expense.');
        const total=checkMoney((refunded.get(original.id)||0)+t.amount);
        if(total>original.amount)throw new Error('Refund exceeds original expense.');
        refunded.set(original.id,total);t.context=original.context;
    }
    const budgets={};for(const [month,b] of Object.entries(raw.budgets)){
        if(!MONTH_KEY.test(month))throw new Error('Invalid budget month.');
        budgets[month]=normalizeBudget(b,month);
    }
    const maxSeq=transactions.reduce((m,t)=>Math.max(m,t.sequence),0);
    const nextSequence=checkMoney(raw.nextSequence,false);
    if(nextSequence<=maxSeq)throw new Error('Invalid ledger sequence.');
    const template=normalizedTemplate(raw.template),customCategories={expense:[],income:[]};
    for(const type of ['expense','income']){
        const saved=raw.customCategories?.[type]??[];
        if(!Array.isArray(saved)||saved.some(c=>typeof c!=='string'||!c.trim()||c==='__custom__'))throw new Error('Invalid custom category.');
        const names=[...saved,...transactions.filter(t=>t.type===type).map(t=>t.category),...(type==='expense'?[...Object.keys(template.categoryLimits),...Object.values(budgets).flatMap(b=>Object.keys(b.categoryLimits))]:[])];
        const seen=new Set(CATEGORIES[type].map(c=>c.toLowerCase()));
        for(const n of names){const c=canonicalCategory(n,type),key=c.toLowerCase();if(c!=='__custom__'&&!seen.has(key)){seen.add(key);customCategories[type].push(c);}}
    }
    const d={version:3,accounts,transactions,budgets,template,customCategories,nextSequence,trackingStart:raw.trackingStart};
    rebuildBalances(d,verifyBalances);
    // Verify month aggregates before committing; refunds are netted against their original expense.
    const months=new Map();
    for(const t of d.transactions){
        const k=t.day.slice(0,7)+'-'+t.type;
        if(t.type!=='adjustment')months.set(k,checkMoney((months.get(k)||0)+t.amount+(t.type==='transfer'?t.fee:0)));
    }
    for(const month of new Set(d.transactions.map(t=>t.day.slice(0,7)))){
        const list=monthTransactions(month,d);
        sumAmounts(list.filter(t=>t.type==='expense'||t.type==='transfer').map(t=>t.type==='expense'?t.amount:t.fee));
        sumAmounts(list.filter(t=>t.type==='income'||t.type==='refund').map(t=>t.amount));
    }
    for(const [month,b] of Object.entries(budgets))checkMoney(b.openingExpenses+sumAmounts(grossPersonalExpenses(d,month).map(t=>t.amount)));
    return d;
}
function migrateV2(raw){
    const prev=normalizeV2State(raw);
    const d=emptyState();
    const months=Object.keys(prev.budgets).sort();
    const today=localDate(),month=monthNow();
    const txDays=prev.transactions.map(t=>t.day).sort();
    const earliest=txDays[0]||today;
    const knownPrior=months.some(m=>m<month)||earliest.slice(0,7)<month;
    const opening=prev.budgets[month]?.openingExpenses||0;
    d.trackingStart=knownPrior||opening?dayOne([months[0],earliest.slice(0,7)].filter(Boolean).sort()[0]||month):earliest<=today?earliest:today;
    const templateMonth=months.filter(m=>m<=month).pop()||months.at(-1);
    if(templateMonth)d.template=normalizedTemplate(prev.budgets[templateMonth]);
    for(const [m,b] of Object.entries(prev.budgets)){
        const first=!knownPrior&&m===month&&!opening&&d.trackingStart.slice(0,7)===m;
        d.budgets[m]={...b,startDay:first?d.trackingStart:dayOne(m),mode:first&&d.trackingStart!==dayOne(m)?'prorated':'full',estimated:false};
    }
    d.accounts=prev.accounts.map(a=>({...a,baseBalance:a.balance,openedDay:d.trackingStart,archived:false}));
    const map=accountMap(d);
    for(const t of [...prev.transactions].reverse()){
        if(t.day>today)throw new Error('An old transaction has a future date. Check device date or restore a valid backup.');
        const tx={...t,sequence:d.nextSequence++,context:'personal',recordOnly:false,fee:0,feePocket:null,refundOf:null,target:null};
        for(const [id,name] of [[tx.accountId,tx.accountName],[tx.destinationAccountId,tx.destinationAccountName]]){
            if(id!==null&&!map.has(id)){
                const a={id,name:name||'Archived account',type:'Bank',balance:0,baseBalance:0,openedDay:tx.day,archived:true};d.accounts.push(a);map.set(id,a);
            }
        }
        d.transactions.unshift(tx);
        for(const [id,delta] of ledgerEffects(tx))map.get(id).baseBalance=signedMoney(map.get(id).baseBalance-delta);
    }
    ensureBudget(d,month);
    return normalizedV3(d,{verifyBalances:true});
}
function ensureBudget(d,month){
    if(d.budgets[month])return;
    const today=monthNow();
    const prior=Object.keys(d.budgets).filter(m=>m<month).sort().pop();
    const past=month<today;
    const template=past&&prior?normalizedTemplate(d.budgets[prior]):normalizedTemplate(d.template);
    const first=d.trackingStart.slice(0,7)===month;
    const startDay=first?d.trackingStart:dayOne(month);
    d.budgets[month]={...template,openingExpenses:0,startDay,mode:first&&startDay!==dayOne(month)?'prorated':'full',estimated:past};
}
function loadState(){
    lastSerialized=localStorage.getItem(STORAGE_KEY);
    if(lastSerialized!==null){
        const parsed=JSON.parse(lastSerialized);
        return parsed.version===3?normalizedV3(parsed,{verifyBalances:true}):migrateV2(parsed);
    }
    const entries=Object.fromEntries(Object.keys(localStorage).filter(isLegacyKey).map(k=>[k,localStorage.getItem(k)]));
    return Object.keys(entries).length?migrateV2(legacyToState(entries)):emptyState();
}
function storeState(next){
    const valid=normalizedV3(next);
    const serialized=JSON.stringify(valid);
    if(localStorage.getItem(STORAGE_KEY)!==lastSerialized)throw new Error('Data changed in another tab. Close and reopen SHMONEY before saving.');
    localStorage.setItem(STORAGE_KEY,serialized);
    lastSerialized=serialized;state=valid;
}
function mutate(change){
    if(!state){alert('Data cannot be opened. Restore a valid backup first.');return false;}
    try{const draft=clone(state);change(draft);storeState(draft);return true;}
    catch(e){alert('Changes were not saved: '+e.message);return false;}
}
function showToast(message){clearTimeout(toastTimer);$('toast').textContent=message;$('toast').hidden=false;toastTimer=setTimeout(()=>{$('toast').hidden=true;},2600);}
function node(tag,content,cls){const e=document.createElement(tag);if(content!==undefined)e.textContent=content;if(cls)e.className=cls;return e;}
function button(content,cls,handler){const b=node('button',content,cls);b.type='button';b.addEventListener('click',handler);return b;}
function setMoney(id,value,highlight=false){const e=$(id);e.textContent=formatRupiah(value);if(highlight)e.classList.toggle('expense',value<0);}
function monthTransactions(month,d=state){return d.transactions.filter(t=>t.day.startsWith(month+'-'));}
function currentBudget(){return state.budgets[activeMonth];}
function refundTotal(d,txId,excluding=null){return sumAmounts(d.transactions.filter(t=>t.type==='refund'&&t.refundOf===txId&&t.id!==excluding).map(t=>t.amount));}
function grossPersonalExpenses(d,month){
    const out=[];
    for(const t of monthTransactions(month,d)){
        if(t.context!=='personal')continue;
        if(t.type==='expense')out.push(t);
        if(t.type==='transfer'&&t.fee>0)out.push({...t,type:'expense',amount:t.fee,category:'Others',pocket:t.feePocket,synthetic:true});
    }return out;
}
function personalExpenses(d,month){
    return grossPersonalExpenses(d,month).map(t=>({...t,amount:t.synthetic?t.amount:t.amount-refundTotal(d,t.id)})).filter(t=>t.amount>0);
}
function businessExpenses(d,month){
    return monthTransactions(month,d).filter(t=>t.context==='business'&&(t.type==='expense'||(t.type==='transfer'&&t.fee>0))).map(t=>t.type==='expense'?t.amount-refundTotal(d,t.id):t.fee);
}
function totalExpensesFor(month){return checkMoney((state.budgets[month]?.openingExpenses||0)+sumAmounts(personalExpenses(state,month).map(t=>t.amount)));}
function effectiveBudget(b,month){
    const days=monthDays(month),start=Number(b.startDay.slice(-2)),period=b.mode==='prorated'?days-start+1:days;
    const scale=n=>Number(BigInt(n)*BigInt(period)/BigInt(days));
    const allocations={...b.allocations},categoryLimits={...b.categoryLimits};
    // Fixed monthly commitments and emergency reserve are not spread per day.
    if(period<days){
        for(const key of ['main','debit'])allocations[key]=scale(allocations[key]);
        for(const name of Object.keys(categoryLimits))if(name!=='Subscription')categoryLimits[name]=scale(categoryLimits[name]);
    }
    return {allocations,categoryLimits,period,days};
}
function categoryTotals(txs){const totals=new Map();for(const t of txs)totals.set(t.category,checkMoney((totals.get(t.category)||0)+t.amount));return totals;}
function remainingDaily(monthLimit,spent,spentToday,days){return {allowance:Math.max(0,Math.floor((monthLimit-spent+spentToday)/Math.max(1,days))),spentToday};}
function visiblePage(id){return !$(id).hidden;}
function refreshMonth(){
    if(!state)return false;
    const day=localDate(),month=day.slice(0,7);
    if(month!==activeMonth){
        const old=activeMonth;
        if(!mutate(d=>ensureBudget(d,month)))return false;
        activeMonth=month;
        if($('budget-month').value===old||!$('budget-month').value){$('budget-month').value=month;loadBudgetFields();renderCategoryLimits();}
        if($('report-month').value===old)$('report-month').value=month;
        renderReports();
    }
    if(day!==latestDay){
        const dateField=$('transaction-date');
        dateField.max=day;
        // A newly-opened, unedited form follows midnight; explicitly backdated/edit forms do not.
        if(!editingTransactionId&&dateField.value===formDay&&formDay===latestDay){dateField.value=day;formDay=day;}
        $('budget-month').max=month;$('budget-start').max=day;
        latestDay=day;previewQuickEntry();
    }
    renderHome();return true;
}
function renderHome(){
    if(!state)return;
    const accounts=state.accounts.filter(a=>!a.archived);
    const total=sumAmounts(accounts.map(a=>a.balance));
    const available=sumAmounts(accounts.filter(a=>!isSavingsAccount(a)).map(a=>a.balance));
    setMoney('total-assets',total);setMoney('available-funds',available);
    $('investment-note').hidden=!accounts.some(a=>a.type==='Investment');
    const b=currentBudget();if(!b)return;
    const effective=effectiveBudget(b,activeMonth),expenses=personalExpenses(state,activeMonth);
    const spent={main:b.openingExpenses,debit:0,subscription:0,reserve:0},todaySpent={main:0,debit:0,subscription:0,reserve:0};
    const today=localDate(),days=monthDays(activeMonth)-Number(today.slice(-2))+1;
    for(const t of expenses){spent[t.pocket]+=t.amount;if(t.day===today)todaySpent[t.pocket]+=t.amount;}
    const main=remainingDaily(effective.allocations.main,spent.main,todaySpent.main,days);
    const debit=remainingDaily(effective.allocations.debit,spent.debit,todaySpent.debit,days);
    const planned=Math.max(0,main.allowance-main.spentToday);
    const monthlyTotal=sumAmounts(Object.values(effective.allocations));
    const left=monthlyTotal-totalExpensesFor(activeMonth);
    const cashCapped=Math.min(planned,available,Math.max(0,left));
    setMoney('daily-allowance',main.allowance);setMoney('daily-remaining',cashCapped);setMoney('spent-today',todaySpent.main);
    // The daily overage is a display-only comparison, not an additional expense.
    const overbudgetToday=Math.max(0,main.spentToday-main.allowance);
    setMoney('overbudget-today',overbudgetToday);
    $('overbudget-today-row').hidden=overbudgetToday===0;
    setMoney('remaining-budget',left,true);
    setMoney('monthly-budget-total',monthlyTotal);
    const monthlyPercent=monthlyTotal>0?Math.max(0,Math.min(100,left/monthlyTotal*100)):0;
    const monthlyTrack=$('monthly-remaining-track'),monthlyFill=$('monthly-remaining-fill');
    monthlyFill.style.width=monthlyPercent+'%';
    monthlyFill.classList.toggle('low',monthlyPercent>0&&monthlyPercent<=20);
    monthlyTrack.classList.toggle('depleted',left<=0);
    monthlyTrack.setAttribute('aria-valuenow',String(Math.round(monthlyPercent)));
    monthlyTrack.setAttribute('aria-valuetext',formatRupiah(left)+' remaining of '+formatRupiah(monthlyTotal));
    $('remaining-days').textContent=days+(days===1?' day':' days');
    const cashNote=$('daily-cash-note');cashNote.hidden=cashCapped===planned;cashNote.textContent='Capped by recorded available funds and total budget. Planned Main Pocket left today: '+formatRupiah(planned)+'.';
    const partial=$('partial-budget-note');partial.hidden=effective.period===effective.days;partial.textContent='Partial month from '+b.startDay+'. Flexible limits are prorated; subscription and reserve stay monthly.';
    for(const key of Object.keys(POCKETS))setMoney('pocket-'+key+'-left',effective.allocations[key]-spent[key],true);
    const flexibleRemaining=Math.min(available,Math.max(0,left),planned+Math.max(0,debit.allowance-debit.spentToday));
    renderCategoryRemaining(effective,expenses,today,days,flexibleRemaining);
}
function categoryRemainingCell(label,remaining,allowance){
    const percent=allowance>0?Math.max(0,Math.min(100,remaining/allowance*100)):0;
    const cell=node('div',undefined,'category-remaining-cell');
    const amount=node('strong',formatRupiah(remaining),remaining<=0?'expense':undefined);
    const track=node('div',undefined,'remaining-track'+(remaining<=0?' depleted':''));
    const bar=node('div',undefined,'remaining-fill'+(percent>0&&percent<=20?' low':''));
    bar.style.width=percent+'%';track.setAttribute('role','progressbar');track.setAttribute('aria-label',label+' remaining budget');
    track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','100');track.setAttribute('aria-valuenow',String(Math.round(percent)));track.setAttribute('aria-valuetext',formatRupiah(remaining)+' remaining');
    track.append(bar);cell.append(amount,track);return cell;
}
function renderCategoryRemaining(effective,expenses,today,days,flexibleRemaining){
    const card=$('category-remaining-card'),list=$('category-remaining-list');if(!card||!list)return;
    const limits=Object.entries(effective.categoryLimits);
    const totals=categoryTotals(expenses),todayTotals=categoryTotals(expenses.filter(t=>t.day===today));
    list.replaceChildren();card.hidden=false;
    if(!limits.length){list.append(node('p','Set monthly category limits in Settings.','empty'));return;}
    const heading=node('div',undefined,'category-remaining-row category-remaining-heading');heading.append(node('span','Category'),node('span','Today'),node('span','Month'));list.append(heading);
    for(const [category,limit] of limits){
        const spent=totals.get(category)||0,spentToday=todayTotals.get(category)||0,remaining=limit-spent;
        const {allowance}=remainingDaily(limit,spent,spentToday,days);
        const left=allowance-spentToday;
        const todayRemaining=left<0?left:Math.min(left,flexibleRemaining);
        const row=node('div',undefined,'category-remaining-row');
        const daily=category==='Subscription'?node('span','—','no-daily'):categoryRemainingCell(category+' today',todayRemaining,allowance);
        row.append(node('span',category,'category-remaining-name'),daily,categoryRemainingCell(category+' this month',remaining,limit));list.append(row);
    }
}

// Budget settings: current-month edits can be isolated from the recurring template.
function settingsMonth(){const m=$('budget-month').value;return MONTH_KEY.test(m)&&m<=monthNow()?m:activeMonth;}
function selectedBudget(){
    const m=settingsMonth();
    if(state.budgets[m])return state.budgets[m];
    const copy=clone(state);ensureBudget(copy,m);return copy.budgets[m];
}
function readAllocationFields(){const out={};for(const key of Object.keys(POCKETS))out[key]=amountInput($(key+'-pocket'));sumAmounts(Object.values(out));return out;}
function budgetWarning(b){
    const limits=sumAmounts(Object.values(b.categoryLimits));
    const usable=sumAmounts([b.allocations.main,b.allocations.debit,b.allocations.subscription]);
    const pieces=[];
    if(limits>usable)pieces.push('Category limits exceed flexible + subscription budget by '+formatRupiah(limits-usable)+'.');
    if((b.categoryLimits.Subscription||0)>b.allocations.subscription)pieces.push('Subscription category limit exceeds its pocket.');
    return pieces.join(' ');
}
function updateAllocationPreview(){
    try{
        const a=readAllocationFields();$('monthly-budget').value=sumAmounts(Object.values(a)).toLocaleString('id-ID');
        if(state){const warning=budgetWarning({...selectedBudget(),allocations:a});$('budget-limit-warning').hidden=!warning;$('budget-limit-warning').textContent=warning;}
    }catch(_){$('monthly-budget').value='Invalid amount';}
}
function loadBudgetFields(){
    if(!state)return;const month=settingsMonth(),b=selectedBudget(),effective=effectiveBudget(b,month);
    $('budget-month').value=month;$('budget-month').max=monthNow();
    if(month!==activeMonth)$('budget-scope').value='once';
    for(const k of Object.keys(POCKETS))$(k+'-pocket').value=b.allocations[k].toLocaleString('id-ID');
    $('budget-mode').value=b.mode;$('budget-start').disabled=b.mode==='full';$('budget-start').value=b.startDay;$('budget-start').min=dayOne(month);$('budget-start').max=month===activeMonth?localDate():month+'-'+monthDays(month);
    updateAllocationPreview();
    const spent=(b.openingExpenses||0)+sumAmounts(personalExpenses(state,month).map(t=>t.amount));
    $('total-expenses').value=spent.toLocaleString('id-ID');
    $('opening-note').hidden=!b.openingExpenses;$('opening-note').textContent='Includes '+formatRupiah(b.openingExpenses)+' earlier expenses without individual records.';
    const note=$('budget-effective-note');note.hidden=effective.period===effective.days&&!b.estimated;
    note.textContent=(b.estimated?'Estimated historical budget. ':'')+(effective.period<effective.days?'Effective period budget: '+formatRupiah(sumAmounts(Object.values(effective.allocations)))+' ('+effective.period+'/'+effective.days+' days; subscription and reserve unchanged).':'');
}
function saveBudget(){
    if(!refreshMonth())return;
    try{
        const month=settingsMonth(),allocations=readAllocationFields(),mode=$('budget-mode').value,startDay=$('budget-start').value;
        if(!validDay(startDay)||startDay.slice(0,7)!==month||startDay>localDate()||!['prorated','full'].includes(mode))throw new Error('Choose a valid tracking start in this month.');
        if(mode==='prorated'&&monthTransactions(month).some(t=>t.day<startDay&&t.type!=='adjustment'))throw new Error('Tracking start cannot be after a recorded transaction.');
        const proposed={...selectedBudget(),allocations,mode,startDay};
        const warning=budgetWarning(proposed);
        if(warning&&!confirm(warning+' Save anyway? Category limits are independent caps.'))return;
        const recurring=$('budget-scope').value==='future'&&month===activeMonth;
        if(mutate(d=>{ensureBudget(d,month);Object.assign(d.budgets[month],{allocations,mode,startDay,estimated:false});if(recurring)d.template.allocations={...allocations};})){
            loadBudgetFields();renderCategoryLimits();renderHome();renderReports();showToast(recurring?'Current & future budget saved':'This month saved');
        }
    }catch(e){alert(e.message);}
}
function categoriesFor(type){
    const base=CATEGORIES[type]||[];
    const tx=state?.transactions.filter(t=>t.type===type).map(t=>t.category)||[];
    const limits=type==='expense'&&state?[...Object.keys(state.template.categoryLimits),...Object.values(state.budgets).flatMap(b=>Object.keys(b.categoryLimits))]:[];
    const result=[],seen=new Set();
    for(const name of [...base,...(state?.customCategories?.[type]||[]),...limits,...tx]){
        const c=canonicalCategory(name,type),key=c.toLowerCase();if(!seen.has(key)){seen.add(key);result.push(c);}
    }
    return result;
}
function populateLimitAmount(){
    if(!state)return;const value=selectedBudget().categoryLimits[$('limit-category').value];$('category-limit-amount').value=Number.isSafeInteger(value)?value.toLocaleString('id-ID'):'';
}
function renderCategoryLimits(){
    if(!state)return;const b=selectedBudget(),select=$('limit-category'),old=select.value;
    select.replaceChildren();for(const c of categoriesFor('expense'))select.add(new Option(c,c));
    if(categoriesFor('expense').includes(old))select.value=old;populateLimitAmount();
    const list=$('category-limit-list');list.replaceChildren();
    for(const [category,limit] of Object.entries(b.categoryLimits)){const row=node('div',undefined,'card-meta');row.append(node('p',category),node('strong',formatRupiah(limit)));list.append(row);}
    const warning=budgetWarning(b);$('budget-limit-warning').hidden=!warning;$('budget-limit-warning').textContent=warning;
}
function saveCategoryLimit(){
    if(!refreshMonth())return;
    try{
        const month=settingsMonth(),category=$('limit-category').value,amount=amountInput($('category-limit-amount'));
        if(!category)throw new Error('Select a category.');
        const limits=new Map(Object.entries(selectedBudget().categoryLimits));if(amount===0)limits.delete(category);else limits.set(category,amount);
        const nextLimits=Object.fromEntries(limits),warning=budgetWarning({...selectedBudget(),categoryLimits:nextLimits});
        if(warning&&!confirm(warning+' Save anyway?'))return;
        const recurring=$('budget-scope').value==='future'&&month===activeMonth;
        if(mutate(d=>{ensureBudget(d,month);d.budgets[month].categoryLimits=nextLimits;d.budgets[month].estimated=false;
            if(recurring){const templateLimits=new Map(Object.entries(d.template.categoryLimits));if(amount===0)templateLimits.delete(category);else templateLimits.set(category,amount);d.template.categoryLimits=Object.fromEntries(templateLimits);}
        })){renderCategoryLimits();renderHome();renderReports();showToast(amount?'Category limit saved':'Category limit removed');}
    }catch(e){alert(e.message);}
}

// Account management and reconciliation checkpoints.
function renderAccounts(){
    const list=$('account-list');list.replaceChildren();if(!state)return;
    if(!state.accounts.length){list.append(node('p','No accounts yet.','empty'));return;}
    for(const account of state.accounts){
        const card=node('div',undefined,'account-card');
        const details=node('div');details.append(node('h3',account.name),node('p',account.type+(account.archived?' • Archived':''),'subtle'));
        const val=node('strong',formatRupiah(account.balance)),actions=node('div',undefined,'account-actions');
        if(account.archived)actions.append(button('Restore','edit-account',()=>setAccountArchived(account.id,false)));
        else{
            actions.append(button('Edit','edit-account',()=>startEditAccount(account.id)));
            if(account.type==='Cash')actions.append(button('Count Cash','edit-account',()=>countCash(account.id)));
            const hasHistory=state.transactions.some(t=>t.accountId===account.id||t.destinationAccountId===account.id);
            actions.append(hasHistory?button('Archive','delete-account',()=>setAccountArchived(account.id,true)):button('Delete','delete-account',()=>deleteAccount(account.id)));
        }
        card.append(details,val,actions);list.append(card);
    }
}
function clearAccountForm(close=true){
    editingAccountId=null;$('account-name').value='';$('account-type').value='Bank';$('account-balance').value='';$('balance-reason').value='';$('balance-reason-group').hidden=true;
    $('add-account').textContent='Add Account';$('cancel-edit').hidden=true;$('account-form').querySelector('summary').textContent='+ Add Account';if(close)$('account-form').open=false;
}
function startEditAccount(id){
    const a=state.accounts.find(a=>a.id===id&&!a.archived);if(!a)return;
    editingAccountId=id;$('account-name').value=a.name;$('account-type').value=a.type;$('account-balance').value=a.balance.toLocaleString('id-ID');$('balance-reason').value='';$('balance-reason-group').hidden=false;
    $('add-account').textContent='Save Changes';$('cancel-edit').hidden=false;$('account-form').querySelector('summary').textContent='Edit / Reconcile Account';$('account-form').open=true;$('account-form').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function newTx(d,fields){
    const day=fields.day||localDate();
    const tx={id:makeId(),sequence:d.nextSequence++,type:fields.type,accountId:fields.accountId,destinationAccountId:null,amount:0,day,date:new Date().toISOString(),context:'personal',pocket:null,fee:0,feePocket:null,recordOnly:false,category:'Others',note:'',refundOf:null,target:null,...fields};
    d.transactions.unshift(tx);ensureBudget(d,day.slice(0,7));return tx;
}
function saveAccount(){
    if(!refreshMonth())return;
    try{
        const name=$('account-name').value.trim().replace(/\s+/g,' '),type=$('account-type').value,balance=amountInput($('account-balance'));
        if(!name||!ACCOUNT_TYPES.includes(type))throw new Error('Enter a valid name and type.');
        const old=state.accounts.find(a=>a.id===editingAccountId);
        if(state.accounts.some(a=>a.id!==editingAccountId&&a.name.toLowerCase()===name.toLowerCase())&&(!old||old.name.toLowerCase()!==name.toLowerCase()))throw new Error('An account with this name already exists.');
        const reason=$('balance-reason').value.trim();
        if(old&&balance!==old.balance&&!reason)throw new Error('Enter a reason for changing the recorded balance.');
        if(old&&balance!==old.balance&&!confirm('Reconcile this account to '+formatRupiah(balance)+'? This is not income or expense.'))return;
        if(mutate(d=>{
            if(editingAccountId!==null){
                const a=d.accounts.find(a=>a.id===editingAccountId);if(!a||a.archived)throw new Error('Account no longer active.');
                if(balance!==a.balance)newTx(d,{type:'adjustment',accountId:a.id,target:balance,note:reason,category:'Balance Adjustment'});
                Object.assign(a,{name,type});
            }else d.accounts.push({id:makeId(),name,type,balance,baseBalance:balance,openedDay:localDate(),archived:false});
        })){clearAccountForm();renderAccounts();renderHome();renderReports();showToast('Account saved');}
    }catch(e){alert(e.message);}
}
function deleteAccount(id){
    if(!state)return;const a=state.accounts.find(x=>x.id===id);if(!a)return;
    if(state.transactions.some(t=>t.accountId===id||t.destinationAccountId===id)){setAccountArchived(id,true);return;}
    if(!confirm('Delete '+a.name+' and remove its balance from SHMONEY?'))return;
    if(mutate(d=>{d.accounts=d.accounts.filter(x=>x.id!==id);})){renderAccounts();renderHome();showToast('Account deleted');}
}
function setAccountArchived(id,archive){
    const a=state?.accounts.find(x=>x.id===id);if(!a)return;
    if(archive&&a.balance!==0){alert('Move or reconcile the remaining balance before archiving this account.');return;}
    if(!confirm(archive?'Archive '+a.name+'? Transaction history remains.':'Restore '+a.name+' to active accounts?'))return;
    if(mutate(d=>{d.accounts.find(x=>x.id===id).archived=archive;})){renderAccounts();renderHome();showToast(archive?'Account archived':'Account restored');}
}
function countCash(id){
    if(!refreshMonth())return;const a=state.accounts.find(x=>x.id===id&&x.type==='Cash'&&!x.archived);if(!a)return;
    const raw=prompt('Count your cash. Enter the actual money in your wallet.',a.balance.toLocaleString('id-ID'));if(raw===null)return;
    try{
        const counted=parseMoneyText(raw);
        if(counted===a.balance){showToast('Cash balance matches');return;}
        const diff=a.balance-counted;
        if(diff>0){
            if(!confirm('Record '+formatRupiah(diff)+' as personal cash spending (Others / Main Pocket)? Use normal transactions instead if you know each category.'))return;
            if(mutate(d=>newTx(d,{type:'expense',accountId:id,amount:diff,pocket:'main',category:'Others',note:'Cash spending reconciliation'}))){renderHome();renderAccounts();renderReports();showToast('Cash spending recorded');}
        }else{
            if(!confirm('Record an adjustment to '+formatRupiah(counted)+'? It will not count as income.'))return;
            if(mutate(d=>newTx(d,{type:'adjustment',accountId:id,target:counted,note:'Cash reconciliation'}))){renderHome();renderAccounts();renderReports();showToast('Cash balance reconciled');}
        }
    }catch(e){alert(e.message);}
}

// Transaction form.
function setDateField(){const today=localDate();$('transaction-date').value=today;$('transaction-date').max=today;formDay=today;}
function getAccount(id){return state?.accounts.find(a=>a.id===id);}
function fillAccountSelects(){
    if(!state)return;const source=$('transaction-account'),old=source.value;
    const edit=state.transactions.find(t=>t.id===editingTransactionId);
    const opts=state.accounts.filter(a=>!a.archived||edit?.accountId===a.id||edit?.destinationAccountId===a.id);
    source.replaceChildren(new Option('Select Account',''));for(const a of opts)source.add(new Option(a.name+' - '+formatRupiah(a.balance),a.id));
    if(opts.some(a=>a.id===old))source.value=old;updateTransferFields();
}
function updateTransferFields(){
    const type=$('transaction-type').value,context=$('transaction-context').value,from=$('transaction-account').value,dest=$('destination-account'),old=dest.value;
    $('transfer-destination').hidden=type!=='transfer';$('category-group').hidden=!['expense','income'].includes(type);$('refund-group').hidden=type!=='refund';$('transaction-context-group').hidden=type==='refund';
    $('transaction-pocket-group').hidden=context==='business'||!(type==='expense'||(type==='transfer'&&Number(parseMoneyTextSafe($('transfer-fee').value))>0));
    dest.replaceChildren(new Option('Select Destination',''));
    const edit=state?.transactions.find(t=>t.id===editingTransactionId);
    if(state)for(const a of state.accounts)if(a.id!==from&&(!a.archived||edit?.destinationAccountId===a.id))dest.add(new Option(a.name+' - '+formatRupiah(a.balance),a.id));
    if([...dest.options].some(o=>o.value===old))dest.value=old;
}
function parseMoneyTextSafe(value){try{return parseMoneyText(value,true);}catch(_){return 0;}}
function updateCategoryOptions(){
    const type=$('transaction-type').value,select=$('transaction-category'),old=select.value;select.replaceChildren();
    if(['expense','income'].includes(type)){for(const c of categoriesFor(type))select.add(new Option(c,c));select.add(new Option('+ Custom Category','__custom__'));if([...select.options].some(o=>o.value===old))select.value=old;}
    else select.add(new Option(type==='refund'?'Refund':'Transfer',type==='refund'?'Refund':'Transfer'));
    toggleCustomCategory();
}
function toggleCustomCategory(){$('custom-category-group').hidden=!['expense','income'].includes($('transaction-type').value)||$('transaction-category').value!=='__custom__';}
function resetPocketForCategory(){
    if($('transaction-type').value==='expense')$('transaction-pocket').value=$('transaction-category').value==='Subscription'?'subscription':'main';
}
function fillRefundOptions(){
    if(!state)return;const select=$('refund-original'),old=select.value;select.replaceChildren(new Option('Choose original expense',''));
    const editing=state.transactions.find(t=>t.id===editingTransactionId);
    for(const t of state.transactions.filter(t=>t.type==='expense').slice().sort((a,b)=>b.day.localeCompare(a.day)||b.sequence-a.sequence)){
        const left=t.amount-refundTotal(state,t.id,editing?.id);
        if(left<=0)continue;
        select.add(new Option(t.day+' · '+(t.note||t.category)+' · '+formatRupiah(left),t.id));
    }
    if([...select.options].some(o=>o.value===old))select.value=old;
    updateRefundInfo();
}
function updateRefundInfo(){
    const id=$('refund-original').value,original=state?.transactions.find(t=>t.id===id&&t.type==='expense');
    $('refund-info').textContent=original?'Remaining refundable: '+formatRupiah(original.amount-refundTotal(state,id,editingTransactionId))+'. Budget is restored in the original expense month.':'Refunds restore the original expense category, not salary income.';
}
function updateTransactionWarning(){
    const warn=$('transaction-warning');if(!state){warn.hidden=true;return;}
    const day=$('transaction-date').value,account=getAccount($('transaction-account').value),type=$('transaction-type').value;
    const pieces=[];
    if(account&&validDay(day)&&(day<account.openedDay||state.transactions.some(t=>t.type==='adjustment'&&t.accountId===account.id&&t.day>=day)))pieces.push('This date is before a balance reconciliation. Tick “already included” if the amount is already reflected in the balance.');
    if(type==='expense'&&$('transaction-context').value==='personal'){
        const c=$('transaction-category').value,month=day.slice(0,7),b=state.budgets[month];
        if(c&&(c==='__custom__'||!Object.hasOwn(b?.categoryLimits||{},c)))pieces.push('No monthly limit set for this category.');
    }
    warn.textContent=pieces.join(' ');warn.hidden=!pieces.length;
}
// Offline personal expense shorthand: note, amount, exact account name, optional date.
const QUICK_MONTHS=['januari','februari','maret','april','mei','juni','juli','agustus','september','oktober','november','desember'];
const QUICK_MONTH_ALIASES=[['jan','january'],['feb','february'],['mar','march'],['apr'],['may'],['jun','june'],['jul','july'],['agu','aug','august'],['sep','sept'],['okt','oct','october'],['nov'],['des','dec','december']];
function quickDate(day,month,year){
    const today=localDate(),currentYear=Number(today.slice(0,4)),currentMonth=Number(today.slice(5,7));
    const y=year?Number(year):(currentMonth===1&&Number(month)===12?currentYear-1:currentYear);
    const result=String(y).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
    if(!validDay(result))throw new Error('Tanggal tidak valid.');
    if(result>today)throw new Error('Tanggal transaksi tidak boleh di masa depan.');
    return result;
}
function quickExtractDate(input){
    let text=input,day=localDate(),m;
    if((m=text.match(/\s+(hari ini|today|kemarin|yesterday)$/i))){
        if(/^(kemarin|yesterday)$/i.test(m[1])){const d=new Date();d.setDate(d.getDate()-1);day=localDate(d);}
    }else if((m=text.match(/\s+(\d{4})-(\d{1,2})-(\d{1,2})$/))){
        day=quickDate(m[3],m[2],m[1]);
    }else if((m=text.match(/\s+(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{4}))?$/))){
        day=quickDate(m[1],m[2],m[3]);
    }else{
        const names=[...QUICK_MONTHS,...QUICK_MONTH_ALIASES.flat()].join('|');
        m=text.match(new RegExp('\\s+(\\d{1,2})\\s+('+names+')(?:\\s+(\\d{4}))?$','i'));
        if(m){
            const n=m[2].toLowerCase(),index=QUICK_MONTHS.findIndex((name,i)=>name===n||QUICK_MONTH_ALIASES[i].includes(n));
            day=quickDate(m[1],index+1,m[3]);
        }
    }
    return {text:m?text.slice(0,m.index).trim():text,day};
}
function quickAmount(token){
    const t=token.trim().replace(/^rp\s*/i,'').toLowerCase(),m=t.match(/^(\d+)(?:[,.](\d{1,2}))?\s*(k|rb|ribu|jt|juta)$/);
    if(!m)return checkMoney(parseMoneyText(t),false);
    const scale=['jt','juta'].includes(m[3])?1000000:1000;
    // Integer arithmetic prevents float rounding and rejects thousands/decimal ambiguity.
    const tail=m[2]||'';
    const value=BigInt(m[1])*BigInt(scale)+(tail?BigInt(tail)*BigInt(scale)/BigInt(10**tail.length):0n);
    if(value>BigInt(Number.MAX_SAFE_INTEGER)||value<=0n)throw new Error('Nominal tidak valid.');
    return Number(value);
}
function quickCategory(note){
    const n=note.toLowerCase();
    if(/\b(adobe|icloud|spotify|netflix|subscription|langganan|subs|youtube premium|chatgpt plus)\b/.test(n))return 'Subscription';
    if(/\b(makan|minum|kopi|coffee|nasi|jajan|sarapan|breakfast|lunch|dinner|snack|susu|teh|roti|pizza|burger|restoran|restaurant|cafe|kafe|bakso|mie|ayam|sate|grabfood|gofood|shopeefood|food|drink|air mineral)\b/.test(n))return 'Food & Drink';
    if(/\b(bensin|bbm|parkir|tol|transport|ojek|taxi|taksi|gojek|grab|pertalite|pertamax|bus|kereta)\b/.test(n))return 'Transport';
    if(/\b(laundry|sabun|shampoo|sampo|skincare|baju|celana|sepatu|pakaian|shopping|belanja|gym|obat|vitamin|potong rambut|barber|parfum)\b/.test(n))return 'Shopping & Personal';
    if(/\b(padel|bioskop|cinema|karaoke|game|hiburan|konser|wisata)\b/.test(n))return 'Entertainment';
    return 'Others';
}
function parseQuickEntry(input,d=state){
    if(typeof input!=='string'||!input.trim()||input.length>200||!d)throw new Error('Ketik: makan 30k bca');
    const parsed=quickExtractDate(input.trim().replace(/\s+/g,' ')),text=parsed.text;
    // Match the longest exact active account suffix; never guess a bank from a partial name.
    const candidates=d.accounts.filter(a=>!a.archived&&text.toLowerCase().endsWith(' '+a.name.trim().replace(/\s+/g,' ').toLowerCase()));
    if(!candidates.length)throw new Error('Rekening tidak dikenali. Gunakan nama rekening yang terdaftar.');
    candidates.sort((a,b)=>b.name.length-a.name.length);
    const account=candidates[0],name=account.name.trim().replace(/\s+/g,' ');
    if(candidates.filter(a=>a.name.trim().replace(/\s+/g,' ').toLowerCase()===name.toLowerCase()).length>1)throw new Error('Nama rekening ganda. Gunakan Manual Entry.');
    const before=text.slice(0,text.length-name.length).trim(),m=before.match(/^(.+?)\s+((?:rp\s*)?\d+(?:[.,]\d+)*(?:\s*(?:k|rb|ribu|jt|juta))?)$/i);
    if(!m)throw new Error('Format: catatan + nominal + rekening + tanggal (opsional).');
    const note=m[1].trim();
    if(/(?:^|\s)(?:rp\s*\d+|\d+(?:[.,]\d+)?\s*(?:k|rb|ribu|jt|juta))(?=\s|$)/i.test(note)||/[+-]\s*$/.test(note))throw new Error('Nominal ganda atau tidak valid.');
    if(/\b(refund|reimburse|reimbursement|gaji|salary|income|pemasukan|uang masuk|tarik tunai|setor tunai|top\s?up|transfer|tf|panera|bisnis|business)\b/i.test(note)&&!/^(?:fee|biaya admin|biaya transfer|admin)\b/i.test(note))throw new Error('Quick Entry hanya untuk pengeluaran pribadi. Gunakan Manual Entry untuk transaksi ini.');
    const amount=quickAmount(m[2]),category=quickCategory(note),pocket=category==='Subscription'?'subscription':'main';
    return {accountId:account.id,accountName:account.name,note,amount,category,pocket,day:parsed.day};
}
function previewQuickEntry(){
    const input=$('quick-entry-input'),preview=$('quick-entry-preview'),save=$('quick-entry-save'),edit=$('quick-entry-details');
    if(!input)return;
    save.disabled=true;edit.disabled=true;preview.className='quick-preview';
    if(!input.value.trim()){preview.textContent='Contoh: makan 30k bca · Tambah “kemarin” atau “29 desember” jika perlu.';return;}
    try{
        const q=parseQuickEntry(input.value);save.disabled=false;edit.disabled=false;preview.className='quick-preview valid';
        preview.textContent=formatRupiah(q.amount)+' · '+q.accountName+' · '+q.day.split('-').reverse().join('/')+'\n'+q.category+' · '+POCKETS[q.pocket];
    }catch(e){preview.className='quick-preview invalid';preview.textContent=e.message;}
}
function fillQuickEntry(q){
    $('transaction-type').value='expense';$('transaction-context').value='personal';
    $('transaction-date').value=q.day;formDay=q.day;$('transaction-account').value=q.accountId;
    updateCategoryOptions();$('transaction-category').value=q.category;$('transaction-pocket').value=q.pocket;
    $('transaction-amount').value=q.amount.toLocaleString('id-ID');$('transaction-note').value=q.note;
    $('destination-account').value='';$('transfer-fee').value='';$('refund-original').value='';$('record-only').checked=false;
    updateTransferFields();toggleCustomCategory();updateTransactionWarning();
}
function saveQuickEntry(editDetails=false){
    if(!state||editingTransactionId!==null)return;
    try{
        const q=parseQuickEntry($('quick-entry-input').value);
        fillQuickEntry(q);
        if(editDetails){$('manual-entry').open=true;$('manual-entry').scrollIntoView?.({block:'start',behavior:'smooth'});return;}
        saveTransaction();
    }catch(e){previewQuickEntry();alert(e.message);}
}

function clearTransactionForm({keepAccount=true}={}){
    editingTransactionId=null;$('quick-entry-card').hidden=false;$('quick-entry-input').value='';$('manual-entry').open=false;previewQuickEntry();$('transaction-title').textContent='Add Transaction';$('save-transaction').textContent='Save Transaction';$('cancel-transaction-edit').hidden=true;
    $('transaction-type').value='expense';$('transaction-context').value='personal';$('transaction-pocket').value='main';$('transaction-category').value='Food & Drink';$('transaction-amount').value='';$('transaction-note').value='';$('custom-category').value='';$('transfer-fee').value='';$('record-only').checked=false;
    if(!keepAccount)$('transaction-account').value='';
    setDateField();fillAccountSelects();updateCategoryOptions();$('transaction-category').value='Food & Drink';$('destination-account').value='';$('refund-original').value='';fillRefundOptions();toggleCustomCategory();updateTransferFields();updateTransactionWarning();
}
function startEditTransaction(id){
    if(!state)return;const t=state.transactions.find(x=>x.id===id);if(!t||t.type==='adjustment')return;
    showPage('transactions',true);editingTransactionId=id;$('quick-entry-card').hidden=true;$('manual-entry').open=true;$('transaction-title').textContent='Edit Transaction';$('save-transaction').textContent='Save Changes';$('cancel-transaction-edit').hidden=false;
    $('transaction-type').value=t.type;$('transaction-context').value=t.context;$('transaction-date').value=t.day;$('transaction-date').max=localDate();formDay=t.day;
    fillAccountSelects();$('transaction-account').value=t.accountId;updateTransferFields();$('destination-account').value=t.destinationAccountId||'';
    $('transfer-fee').value=t.fee?t.fee.toLocaleString('id-ID'):'';$('transaction-pocket').value=t.pocket||t.feePocket||'main';updateCategoryOptions();$('transaction-category').value=t.category;
    $('transaction-amount').value=t.amount.toLocaleString('id-ID');$('transaction-note').value=t.note;$('record-only').checked=t.recordOnly;fillRefundOptions();$('refund-original').value=t.refundOf||'';updateRefundInfo();updateTransferFields();updateTransactionWarning();
}
function canonicalCustom(name,type){
    const c=canonicalCategory(name,type),existing=categoriesFor(type).find(x=>x.toLowerCase()===c.toLowerCase());return existing||c;
}
function saveTransaction(){
    if(!refreshMonth())return;
    try{
        const type=$('transaction-type').value,accountId=$('transaction-account').value,destination=$('destination-account').value,day=$('transaction-date').value;
        const amount=amountInput($('transaction-amount'),false),note=$('transaction-note').value.trim(),recordOnly=!!$('record-only').checked;
        if(!['expense','income','transfer','refund'].includes(type)||!validDay(day)||day>localDate())throw new Error('Choose a valid transaction type and date.');
        const old=state.transactions.find(t=>t.id===editingTransactionId),account=getAccount(accountId);
        if(!account||(account.archived&&old?.accountId!==accountId))throw new Error('Choose an active account.');
        let context=$('transaction-context').value,category=$('transaction-category').value,refundOf=null;
        const fee=type==='transfer'?amountInput($('transfer-fee'),true,true):0;
        let pocket=type==='expense'?(context==='business'?'main':$('transaction-pocket').value):null;
        let feePocket=type==='transfer'&&fee>0?(context==='business'?'main':$('transaction-pocket').value):null;
        if(type==='transfer'){
            const to=getAccount(destination);if(!to||to.id===accountId||(to.archived&&old?.destinationAccountId!==to.id))throw new Error('Choose a different active destination.');
            category='Transfer';
        }else if(type==='refund'){
            refundOf=$('refund-original').value;
            const original=state.transactions.find(t=>t.id===refundOf&&t.type==='expense');
            if(!original||day<original.day||amount>original.amount-refundTotal(state,original.id,editingTransactionId))throw new Error('Choose an original expense, valid date, and amount no larger than the refundable balance.');
            context=original.context;category='Refund';
        }else{
            if(category==='__custom__'){
                category=$('custom-category').value.trim();
                if(!category||category==='__custom__')throw new Error('Enter a category name.');
            }
            category=canonicalCustom(category,type);
        }
        if(type==='expense'&&context==='personal'&&category==='Subscription'&&pocket!=='subscription'){
            if(!confirm('Subscription is normally allocated to the Subscription pocket. Keep the selected pocket?'))return;
        }
        if(old&&old.type==='expense'&&refundTotal(state,old.id)>0&&type!=='expense')throw new Error('This expense has refunds. Remove or edit the refunds first.');
        if(recordOnly&&!old&&!confirm('Record this transaction in history without changing account balances?'))return;
        if(!recordOnly&&!old&&(day<account.openedDay||state.transactions.some(t=>t.type==='adjustment'&&t.accountId===accountId&&t.day>=day))&&!confirm('This transaction predates your starting/reconciled balance. Continue and change the recorded balance? If it was already included, cancel and tick “Already included”.'))return;
        const month=day.slice(0,7);
        const fields={type,accountId,destinationAccountId:type==='transfer'?destination:null,amount,day,context,pocket,fee,feePocket,recordOnly,category,note,refundOf,target:null,date:old?.day===day?old.date:new Date().toISOString()};
        if(mutate(d=>{
            ensureBudget(d,month);
            const b=d.budgets[month];if(b.mode==='prorated'&&day<b.startDay)b.startDay=day;
            if(day<d.trackingStart)d.trackingStart=day;
            if(old){const t=d.transactions.find(x=>x.id===old.id);Object.assign(t,fields);}
            else newTx(d,fields);
        })){
            const wasEdit=!!old;clearTransactionForm();renderHome();renderAccounts();loadBudgetFields();renderReports();showPage(wasEdit?'reports':'home');showToast(wasEdit?'Transaction updated':'Transaction saved');
        }
    }catch(e){alert(e.message);}
}
function undoTransaction(id){
    if(!refreshMonth())return;const t=state.transactions.find(x=>x.id===id);if(!t)return;
    if(t.type==='adjustment'){alert('This is a reconciliation checkpoint. Use Edit Account to record a new balance correction instead.');return;}
    if(t.type==='expense'&&refundTotal(state,t.id)>0){alert('Remove linked refunds before undoing this expense.');return;}
    if(!confirm('Undo this transaction? Balances and budgets will be recalculated.'))return;
    if(mutate(d=>{d.transactions=d.transactions.filter(x=>x.id!==id);})){renderAccounts();renderHome();loadBudgetFields();renderReports();showToast('Transaction undone');}
}

// Reports: cash flow by actual receipt/payment date, category budgets net of linked refunds.
function chartItem(parent,label,value,percent,caption,color){
    const item=node('div',undefined,'chart-item'),heading=node('div',undefined,'chart-label');heading.append(node('span',label),node('strong',value));
    const track=node('div',undefined,'chart-track'),bar=node('div',undefined,'chart-bar');bar.style.width=Math.max(0,Math.min(100,percent))+'%';if(color)bar.style.backgroundColor=color;
    track.append(bar);item.append(heading,track,node('p',caption,'chart-caption'));parent.append(item);
}
function accountLabel(id){const a=getAccount(id);return a?a.name+(a.archived?' (archived)':''):'Archived account';}
function renderReports(){
    if(!state)return;const input=$('report-month');
    if(!MONTH_KEY.test(input.value)||input.value>monthNow())input.value=activeMonth;input.max=monthNow();
    const month=input.value,txs=monthTransactions(month).slice().sort((a,b)=>b.day.localeCompare(a.day)||b.sequence-a.sequence);
    const income=sumAmounts(txs.filter(t=>t.type==='income').map(t=>t.amount));
    const expenses=sumAmounts(txs.filter(t=>t.type==='expense'||t.type==='transfer').map(t=>t.type==='expense'?t.amount:t.fee));
    const refunds=sumAmounts(txs.filter(t=>t.type==='refund').map(t=>t.amount));
    const personal=personalExpenses(state,month),personalTotal=sumAmounts(personal.map(t=>t.amount)),business=sumAmounts(businessExpenses(state,month));
    setMoney('report-income',income);setMoney('report-expenses',expenses);setMoney('report-refunds',refunds);setMoney('report-net',signedMoney(income-expenses+refunds),true);
    setMoney('report-personal-expenses',personalTotal+(state.budgets[month]?.openingExpenses||0));
    setMoney('report-business-expenses',business);$('report-business-section').hidden=business===0;$('report-refunds-section').hidden=refunds===0;
    const opening=state.budgets[month]?.openingExpenses||0;
    const openingNote=$('report-opening-note');openingNote.hidden=!opening&&!state.budgets[month]?.estimated;
    openingNote.textContent=(opening?'Personal budget includes '+formatRupiah(opening)+' earlier expenses without category records. ':'')+(state.budgets[month]?.estimated?'Historical budget is an estimate based on the saved plan.':'');
    const list=$('transaction-list');list.replaceChildren();if(!txs.length)list.append(node('p','No transactions in this month.','empty'));
    for(const t of txs){
        const card=node('div',undefined,'transaction-card'),details=node('div',undefined,'details');
        const name=t.type==='refund'?'Refund':t.type==='adjustment'?'Balance Adjustment':t.category;
        details.append(node('h3',t.note||name));
        let line=t.type==='transfer'?accountLabel(t.accountId)+' → '+accountLabel(t.destinationAccountId):accountLabel(t.accountId)+' • '+name+(t.type==='expense'&&t.context==='personal'?' • '+POCKETS[t.pocket]:'');
        if(t.context==='business')line+=' • Business';if(t.recordOnly)line+=' • Record only';
        details.append(node('p',line),node('p',t.day.split('-').reverse().join('/')));
        if(t.type==='transfer'&&t.fee)details.append(node('p','Fee '+formatRupiah(t.fee)));
        if(t.type==='refund'){const o=state.transactions.find(x=>x.id===t.refundOf);details.append(node('p','For '+(o?.note||o?.category||'expense')+' · '+o?.day));}
        if(t.type==='expense'&&refundTotal(state,t.id)>0)details.append(node('p','Refunded: '+formatRupiah(refundTotal(state,t.id))));
        if(t.type==='adjustment')details.append(node('p','Reconciled to '+formatRupiah(t.target)));
        const value=t.type==='adjustment'?t.adjustmentDelta:t.amount;
        const sign=t.type==='expense'?'-':t.type==='income'||t.type==='refund'?'+':t.type==='adjustment'&&value>0?'+':'';
        const color=t.type==='expense'?'expense':t.type==='income'||t.type==='refund'?'income':'';
        const amount=node('p',sign+formatRupiah(value),'transaction-amount '+color),actions=node('div',undefined,'transaction-actions');
        if(t.type!=='adjustment')actions.append(button('Edit','edit-account',()=>startEditTransaction(t.id)),button('Undo','delete-account undo',()=>undoTransaction(t.id)));
        card.append(details,amount,actions);list.append(card);
    }
    const totals=categoryTotals(personal),chart=$('category-chart');chart.replaceChildren();
    if(!personalTotal)chart.append(node('p','No personal expenses recorded.','empty'));
    else for(const [name,amount] of [...totals.entries()].sort((a,b)=>b[1]-a[1]))chartItem(chart,name,formatRupiah(amount),amount/personalTotal*100,(amount/personalTotal*100).toFixed(1)+'%');
    const budget=state.budgets[month],limits=Object.entries(budget?effectiveBudget(budget,month).categoryLimits:{}),section=$('category-limit-report'),progress=$('category-limit-progress');
    progress.replaceChildren();section.hidden=limits.length===0;
    for(const [name,limit] of limits){
        const spent=totals.get(name)||0,left=limit-spent,pct=limit>0?Math.max(0,Math.min(100,left/limit*100)):0;
        chartItem(progress,name,formatRupiah(left),pct,formatRupiah(left)+' left / '+formatRupiah(limit),pct<=20?'var(--red)':'var(--bar)');
    }
}

// Backup: encrypted export is optional; restores validate the ledger before replacing it.
function backupObject(){return {app:'SHMONEY',version:3,exportedAt:new Date().toISOString(),data:state};}
function bytesTo64(bytes){let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(text);}
function base64ToBytes(text){if(typeof text!=='string'||!text.length)throw new Error('Invalid encrypted backup.');const raw=atob(text);return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function backupKey(password,salt){
    if(!crypto.subtle)throw new Error('Password-protected backup needs HTTPS or localhost.');
    const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:250000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function encryptBackup(data,password){
    const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await backupKey(password,salt);
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(JSON.stringify(data)));
    return {app:'SHMONEY',version:3,encrypted:true,kdf:'PBKDF2-SHA256-250000',cipher:'AES-GCM',salt:bytesTo64(salt),iv:bytesTo64(iv),ciphertext:bytesTo64(new Uint8Array(encrypted))};
}
async function decryptBackup(wrapper,password){
    if(wrapper.kdf!=='PBKDF2-SHA256-250000'||wrapper.cipher!=='AES-GCM')throw new Error('Unsupported encrypted backup format.');
    const salt=base64ToBytes(wrapper.salt),iv=base64ToBytes(wrapper.iv),ciphertext=base64ToBytes(wrapper.ciphertext);
    if(salt.length!==16||iv.length!==12||ciphertext.length<16)throw new Error('Invalid encrypted backup.');
    try{
        const key=await backupKey(password,salt),plain=await crypto.subtle.decrypt({name:'AES-GCM',iv},key,ciphertext);
        return JSON.parse(new TextDecoder().decode(plain));
    }catch(_){throw new Error('Incorrect password or damaged encrypted backup.');}
}
function downloadBackup(backup,locked){
    const url=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));
    const link=node('a');link.href=url;link.download='SHMONEY-Backup-'+localDate()+(locked?'-locked':'')+'.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
function renderBackupStatus(){
    let last=null,recovery=null;try{last=localStorage.getItem(BACKUP_DATE_KEY);recovery=localStorage.getItem(RECOVERY_KEY);}catch(_){}
    $('restore-recovery').hidden=!(recovery&&state);
    $('backup-status').textContent=last?'Last export requested: '+last.slice(0,10)+'. Keep the downloaded file in Files.':'No backup export recorded on this device. Export regularly.';
}
async function exportBackup(locked=false){
    if(!state){alert('Data cannot be read. Existing storage was not changed.');return;}
    if(backupBusy)return;backupBusy=true;
    try{
        let data=backupObject();
        if(locked){
            const pass=prompt('Create a backup password (at least 8 characters). Keep it safe; it cannot be recovered.');
            if(pass===null)return;if(pass.length<8)throw new Error('Use at least 8 characters.');
            const again=prompt('Confirm backup password.');if(again===null)return;if(again!==pass)throw new Error('Passwords do not match.');
            data=await encryptBackup(data,pass);
        }
        downloadBackup(data,locked);
        try{localStorage.setItem(BACKUP_DATE_KEY,new Date().toISOString());}catch(_){}
        renderBackupStatus();showToast('Backup export requested');
    }catch(e){alert('Export failed: '+e.message);}finally{backupBusy=false;}
}
function parseBackup(backup){
    if(!recordObject(backup)||backup.app!=='SHMONEY')throw new Error('Choose a valid SHMONEY backup.');
    if(backup.version===3)return normalizedV3(backup.data,{verifyBalances:true,rejectFuture:true});
    if(backup.version===2||backup.version===1){
        const old=backup.version===2?normalizeV2State(backup.data):legacyToState(backup.data);
        // Do not silently create missing accounts for imported backups (only migration of existing local data).
        const ids=new Set(old.accounts.map(a=>a.id));
        for(const t of old.transactions)if(!ids.has(t.accountId)||(t.type==='transfer'&&!ids.has(t.destinationAccountId)))throw new Error('Backup contains a transaction with a missing account. Use an intact backup.');
        return migrateV2(old);
    }
    throw new Error('Unsupported backup version.');
}
function restorePreview(next,exportedAt){
    const balance=sumAmounts(next.accounts.map(a=>a.balance));
    return 'Replace all current SHMONEY data?\nBackup: '+(typeof exportedAt==='string'?exportedAt.slice(0,19):'Unknown date')+'\nAccounts: '+next.accounts.length+'\nTransactions: '+next.transactions.length+'\nRecorded assets: '+formatRupiah(balance)+'\nCurrent data will be saved as a local recovery copy first. Export a separate backup too.';
}
function replaceWithRecovery(next){
    ensureBudget(next,monthNow());
    if(localStorage.getItem(STORAGE_KEY)!==lastSerialized)throw new Error('Data changed in another tab. Reopen SHMONEY.');
    // Preserve even a corrupt string before replacing it. If quota is insufficient, abort the restore.
    if(lastSerialized!==null)localStorage.setItem(RECOVERY_KEY,lastSerialized);
    storeState(next);
}
async function restoreBackup(input){
    const file=input.files?.[0];if(!file||backupBusy)return;backupBusy=true;
    try{
        if(file.size>40*1024*1024)throw new Error('Backup file is too large.');
        let backup=JSON.parse(await file.text());
        if(backup?.encrypted){const pass=prompt('Enter the password for this backup.');if(pass===null)return;backup=await decryptBackup(backup,pass);}
        const next=parseBackup(backup);
        if(!confirm(restorePreview(next,backup.exportedAt)))return;
        replaceWithRecovery(next);location.reload();
    }catch(e){alert('Restore failed: '+e.message);}finally{backupBusy=false;input.value='';}
}
function restoreRecovery(){
    try{
        const raw=localStorage.getItem(RECOVERY_KEY);if(!raw)throw new Error('No recovery copy.');
        const parsed=JSON.parse(raw);
        const next=parsed.version===3?normalizedV3(parsed,{verifyBalances:true,rejectFuture:true}):migrateV2(parsed);
        if(!confirm(restorePreview(next,'Local recovery copy')))return;
        replaceWithRecovery(next);location.reload();
    }catch(e){alert('Recovery failed: '+e.message);}
}

function showPage(page,preserveEdit=false){
    if(!$(page))return;refreshMonth();
    for(const el of document.querySelectorAll('.page'))el.hidden=el.id!==page;
    for(const b of document.querySelectorAll('nav button')){if(b.dataset.page===page)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}
    if(page==='accounts')renderAccounts();
    if(page==='transactions'&&state){
        if(!preserveEdit){clearTransactionForm();}
        else{fillAccountSelects();updateCategoryOptions();fillRefundOptions();}
    }
    if(page==='reports')renderReports();
    if(page==='settings'){loadBudgetFields();renderCategoryLimits();renderBackupStatus();}
    window.scrollTo({top:0,behavior:'auto'});
}
function init(){
    // Avoid touching data if an interrupted PWA update supplied mismatched HTML.
    if(!$('budget-month')||!$('refund-original')||!$('backup-status')||!$('quick-entry-input')){
        const warning=$('storage-warning');if(warning){warning.hidden=false;warning.textContent='App update incomplete. Close and reopen online before recording transactions.';}
        return;
    }
    try{
        state=loadState();activeMonth=monthNow();latestDay=localDate();ensureBudget(state,activeMonth);
        const serialized=JSON.stringify(normalizedV3(state));
        if(lastSerialized!==serialized)storeState(state);else state=JSON.parse(serialized);
    }catch(e){
        state=null;$('storage-warning').hidden=false;$('storage-warning').textContent='Data could not be opened. No data was removed. Restore a valid backup from Settings. '+e.message;
        for(const id of ['add-account','save-transaction','save-budget','save-category-limit'])$(id).disabled=true;
    }
    for(const id of ['account-balance','transaction-amount','category-limit-amount','transfer-fee',...Object.keys(POCKETS).map(k=>k+'-pocket')]){
        $(id).addEventListener('beforeinput',event=>{
            if(event.inputType==='insertText'&&event.data&&!/^\d+$/.test(event.data))event.preventDefault();
        });
        $(id).addEventListener('input',event=>{
            const input=$(id);
            // Normal keypad typing/deletion may briefly leave an incomplete thousands group.
            // Paste/other input is never silently reinterpreted as a larger number.
            if(event?.inputType&&(/^(insertText|deleteContent)/.test(event.inputType))&&/^[\d.]*$/.test(input.value)){
                const text=input.value.replace(/\./g,'');if(text)input.value=text;
            }
            formatInput(input);if(id.endsWith('-pocket'))updateAllocationPreview();if(id==='transfer-fee')updateTransferFields();
        });
    }
    $('quick-entry-input').addEventListener('input',previewQuickEntry);
    $('quick-entry-form').addEventListener('submit',e=>{e.preventDefault();saveQuickEntry();});
    $('quick-entry-details').addEventListener('click',()=>saveQuickEntry(true));
    $('save-budget').addEventListener('click',saveBudget);$('add-account').addEventListener('click',saveAccount);$('cancel-edit').addEventListener('click',()=>clearAccountForm());
    $('account-form').addEventListener('toggle',()=>{if(!$('account-form').open&&editingAccountId!==null)clearAccountForm(false);});
    $('budget-month').addEventListener('change',()=>{loadBudgetFields();renderCategoryLimits();});$('budget-mode').addEventListener('change',()=>{$('budget-start').disabled=$('budget-mode').value==='full';});
    $('save-transaction').addEventListener('click',saveTransaction);$('cancel-transaction-edit').addEventListener('click',()=>{clearTransactionForm();showPage('reports');});
    $('transaction-type').addEventListener('change',()=>{updateCategoryOptions();resetPocketForCategory();updateTransferFields();fillRefundOptions();updateTransactionWarning();});
    $('transaction-context').addEventListener('change',()=>{updateTransferFields();updateTransactionWarning();});
    $('transaction-account').addEventListener('change',()=>{updateTransferFields();updateTransactionWarning();});
    $('transaction-date').addEventListener('change',updateTransactionWarning);
    $('transaction-category').addEventListener('change',()=>{toggleCustomCategory();resetPocketForCategory();updateTransferFields();updateTransactionWarning();});
    $('refund-original').addEventListener('change',updateRefundInfo);$('report-month').addEventListener('change',renderReports);
    $('limit-category').addEventListener('change',populateLimitAmount);$('save-category-limit').addEventListener('click',saveCategoryLimit);
    $('export-data').addEventListener('click',()=>exportBackup(false));$('export-locked').addEventListener('click',()=>exportBackup(true));$('import-data').addEventListener('click',()=>$('backup-file').click());$('backup-file').addEventListener('change',e=>restoreBackup(e.target));$('restore-recovery').addEventListener('click',restoreRecovery);
    for(const b of document.querySelectorAll('nav button'))b.addEventListener('click',()=>{showPage(b.dataset.page);if(b.dataset.page==='transactions'&&state)$('quick-entry-input').focus?.();});
    if(state){
        $('budget-month').value=activeMonth;$('budget-scope').value='future';$('report-month').value=activeMonth;
        loadBudgetFields();renderCategoryLimits();clearTransactionForm();renderHome();renderAccounts();renderReports();renderBackupStatus();
    }
    window.addEventListener('focus',refreshMonth);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshMonth();});setInterval(()=>{if(!document.hidden)refreshMonth();},60000);
    if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(e=>console.warn('Service worker unavailable:',e));
}
init();
