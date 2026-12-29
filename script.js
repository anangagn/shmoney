/* SHMONEY v2.0 — local ledger. The legacy keys are read once for migration
   and left untouched as a recovery copy. New changes commit as one state. */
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
function digits(value) { return String(value ?? '').replace(/\D/g,''); }
function formatInput(input) { const raw = digits(input.value).replace(/^0+(?=\d)/,''); input.value = raw.replace(/\B(?=(\d{3})+(?!\d))/g,'.'); }
function amountInput(input, allowZero = true) {
    const raw = digits(input.value);
    const n = raw === '' ? NaN : Number(raw);
    if (!Number.isSafeInteger(n) || n < 0 || (!allowZero && n === 0)) throw new Error('Enter a valid amount.');
    return n;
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
function canonicalCategory(name,type) { const val = typeof name === 'string' ? name.trim() : ''; if (type === 'transfer') return 'Transfer'; return (type === 'income' ? INCOME_ALIASES : EXPENSE_ALIASES).get(val) || val || 'Others'; }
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
    return Object.fromEntries(limits);
}
function normalizeAllocations(raw) {
    if (!recordObject(raw)) throw new Error('Invalid budget allocation.');
    const allocations = {};
    for (const key of Object.keys(POCKETS)) allocations[key] = checkMoney(raw[key]);
    sumAmounts(Object.values(allocations));
    return allocations;
}
function normalizeState(raw) {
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
    const normalized = normalizeState(raw);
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
    return normalizeState(normalized);
}
function ensureBudget(draft,month) {
    if (draft.budgets[month]) return;
    const previous = Object.keys(draft.budgets).filter(key=>key<month).sort().pop();
    const old = previous ? draft.budgets[previous] : null;
    draft.budgets[month] = {allocations:{...(old?.allocations||DEFAULT_ALLOCATIONS)},openingExpenses:0,categoryLimits:clone(old?.categoryLimits||{})};
}
function loadState() {
    lastSerialized = localStorage.getItem(STORAGE_KEY);
    if (lastSerialized !== null) return normalizeState(JSON.parse(lastSerialized));
    const entries = Object.fromEntries(Object.keys(localStorage).filter(isLegacyKey).map(key=>[key,localStorage.getItem(key)]));
    return legacyToState(entries);
}
function storeState(next) {
    const normalized = normalizeState(next);
    if (localStorage.getItem(STORAGE_KEY) !== lastSerialized) throw new Error('Data changed in another tab. Reopen SHMONEY before saving.');
    const serialized = JSON.stringify(normalized);
    localStorage.setItem(STORAGE_KEY,serialized); // one atomic write: balance + transaction + budget
    lastSerialized = serialized;
    state = normalized;
}
function mutate(change) {
    if (!state) { alert('Data cannot be opened. Restore a valid backup first.'); return false; }
    try { const draft = clone(state); change(draft); storeState(draft); return true; }
    catch (error) { alert('Changes were not saved: '+error.message); return false; }
}
function showToast(message) { clearTimeout(toastTimer); $('toast').textContent=message; $('toast').hidden=false; toastTimer=setTimeout(()=>{$('toast').hidden=true;},2600); }
function node(tag,text,className) { const element=document.createElement(tag); if(text!==undefined)element.textContent=text; if(className)element.className=className; return element; }
function button(text,className,handler) { const b=node('button',text,className); b.type='button'; b.addEventListener('click',handler); return b; }
function setMoney(id,value,highlight=false) { const e=$(id); e.textContent=formatRupiah(value); if(highlight)e.classList.toggle('expense',value<0); }
function monthTransactions(month,source=state.transactions) { return source.filter(t=>t.day.startsWith(month+'-')); }
function expensesFor(month) { return monthTransactions(month).filter(t=>t.type==='expense'); }
function currentBudget() { return state.budgets[activeMonth]; }
function totalExpensesFor(month) { return checkMoney((state.budgets[month]?.openingExpenses||0)+sumAmounts(expensesFor(month).map(t=>t.amount))); }
function refreshMonth() {
    if (!state) return false;
    const month=monthNow();
    if (month!==activeMonth) {
        if (!mutate(d=>ensureBudget(d,month))) return false;
        activeMonth=month; loadBudgetFields(); renderCategoryLimits();
        $('transaction-date').max=localDate();
    }
    renderHome();
    return true;
}

// Home and monthly budgets
function renderHome() {
    if(!state)return;
    const total=sumAmounts(state.accounts.map(a=>a.balance));
    const available=sumAmounts(state.accounts.filter(a=>!isSavingsAccount(a)).map(a=>a.balance));
    setMoney('total-assets',total); setMoney('available-funds',available);
    $('investment-note').hidden=!state.accounts.some(a=>a.type==='Investment');
    const budget=currentBudget(); if(!budget)return;
    const expenses=expensesFor(activeMonth);
    const spentByPocket={main:budget.openingExpenses,debit:0,subscription:0,reserve:0};
    for(const t of expenses) spentByPocket[t.pocket]+=t.amount;
    const date=new Date(); const remainingDays=new Date(date.getFullYear(),date.getMonth()+1,0).getDate()-date.getDate()+1;
    const mainSpentToday=sumAmounts(expenses.filter(t=>t.pocket==='main'&&t.day===localDate(date)).map(t=>t.amount));
    const allowance=Math.max(0,Math.floor((budget.allocations.main-spentByPocket.main+mainSpentToday)/remainingDays));
    setMoney('daily-allowance',allowance); setMoney('daily-remaining',Math.max(0,allowance-mainSpentToday)); setMoney('spent-today',mainSpentToday);
    setMoney('remaining-budget',sumAmounts(Object.values(budget.allocations))-totalExpensesFor(activeMonth),true);
    $('remaining-days').textContent=remainingDays+(remainingDays===1?' day':' days');
    for(const key of Object.keys(POCKETS))setMoney('pocket-'+key+'-left',budget.allocations[key]-spentByPocket[key],true);
    renderCategoryRemaining(budget,expenses,localDate(date),remainingDays);
}
function renderCategoryRemaining(budget,expenses,today,remainingDays) {
    const card=$('category-remaining-card');
    const list=$('category-remaining-list');
    if(!card||!list)return;
    const limits=Object.entries(budget.categoryLimits);
    const totals=categoryTotals(expenses);
    const todayTotals=categoryTotals(expenses.filter(t=>t.day===today));
    list.replaceChildren();
    card.hidden=false;
    if(!limits.length){
        list.append(node('p','Set monthly category limits in Settings.','empty'));
        return;
    }
    const heading=node('div',undefined,'category-remaining-row category-remaining-heading');
    heading.append(node('span','Category'),node('span','Today'),node('span','Month'));
    list.append(heading);
    for(const [category,limit] of limits){
        const spentToday=todayTotals.get(category)||0;
        const remaining=limit-(totals.get(category)||0);
        const allowance=Math.max(0,Math.floor((remaining+spentToday)/remainingDays));
        const todayRemaining=allowance-spentToday;
        const row=node('div',undefined,'category-remaining-row');
        row.append(
            node('span',category,'category-remaining-name'),
            categoryRemainingCell(category+' today',todayRemaining,allowance),
            categoryRemainingCell(category+' this month',remaining,limit)
        );
        list.append(row);
    }
}
function categoryRemainingCell(label,remaining,allowance) {
    const percent=allowance>0?Math.max(0,Math.min(100,remaining/allowance*100)):0;
    const cell=node('div',undefined,'category-remaining-cell');
    const amount=node('strong',formatRupiah(remaining),remaining<=0?'expense':undefined);
    const track=node('div',undefined,'remaining-track'+(remaining<=0?' depleted':''));
    const bar=node('div',undefined,'remaining-fill'+(percent>0&&percent<=20?' low':''));
    bar.style.width=percent+'%';
    track.setAttribute('role','progressbar');
    track.setAttribute('aria-label',label+' remaining budget');
    track.setAttribute('aria-valuemin','0');
    track.setAttribute('aria-valuemax','100');
    track.setAttribute('aria-valuenow',String(Math.round(percent)));
    track.setAttribute('aria-valuetext',formatRupiah(remaining)+' remaining');
    track.append(bar);
    cell.append(amount,track);
    return cell;
}
function readAllocationFields() {
    const result={};
    for(const key of Object.keys(POCKETS)) result[key]=amountInput($(key+'-pocket'));
    sumAmounts(Object.values(result)); return result;
}
function updateAllocationPreview() {
    try { $('monthly-budget').value=sumAmounts(Object.keys(POCKETS).map(key=>{const raw=digits($(key+'-pocket').value); return checkMoney(Number(raw));})).toLocaleString('id-ID'); }
    catch (_) { $('monthly-budget').value='Invalid amount'; }
}
function loadBudgetFields() {
    if(!state)return;
    const budget=currentBudget();
    for(const key of Object.keys(POCKETS))$(key+'-pocket').value=budget.allocations[key].toLocaleString('id-ID');
    updateAllocationPreview(); $('total-expenses').value=totalExpensesFor(activeMonth).toLocaleString('id-ID');
    $('opening-note').hidden=!budget.openingExpenses;
    $('opening-note').textContent='Includes '+formatRupiah(budget.openingExpenses)+' of earlier expenses without individual transactions.';
}
function saveBudget() {
    if(!refreshMonth())return;
    try { const allocations=readAllocationFields(); if(mutate(d=>{d.budgets[activeMonth].allocations=allocations;})){loadBudgetFields();renderHome();showToast('Budget saved');} }
    catch(e){alert(e.message);}
}

// Accounts
function renderAccounts(){
    const list=$('account-list'); list.replaceChildren(); if(!state)return;
    if(!state.accounts.length){list.append(node('p','No accounts yet.','empty'));return;}
    for(const account of state.accounts){
        const card=node('div',undefined,'account-card');
        const details=node('div'); details.append(node('h3',account.name),node('p',account.type,'subtle'));
        const value=node('strong',formatRupiah(account.balance));
        const actions=node('div',undefined,'account-actions');
        actions.append(button('Edit','edit-account',()=>startEditAccount(account.id)),button('Delete','delete-account',()=>deleteAccount(account.id)));
        card.append(details,value,actions);list.append(card);
    }
}
function clearAccountForm(close=true){editingAccountId=null;$('account-name').value='';$('account-type').value='Bank';$('account-balance').value='';$('add-account').textContent='Add Account';$('cancel-edit').hidden=true;$('account-form').querySelector('summary').textContent='+ Add Account';if(close)$('account-form').open=false;}
function startEditAccount(id){
    const a=state.accounts.find(a=>a.id===id);if(!a)return;
    editingAccountId=id;$('account-name').value=a.name;$('account-type').value=a.type;$('account-balance').value=a.balance.toLocaleString('id-ID');$('add-account').textContent='Save Changes';$('cancel-edit').hidden=false;$('account-form').querySelector('summary').textContent='Edit Account';$('account-form').open=true;$('account-form').scrollIntoView({behavior:'smooth',block:'nearest'});
}
function saveAccount(){
    if(!refreshMonth())return;
    try{
        const name=$('account-name').value.trim(); const type=$('account-type').value; const balance=amountInput($('account-balance'));
        if(!name||!ACCOUNT_TYPES.includes(type))throw new Error('Enter a valid account name and type.');
        if(mutate(d=>{if(editingAccountId!==null){const a=d.accounts.find(a=>a.id===editingAccountId);if(!a)throw new Error('Account no longer exists.');Object.assign(a,{name,type,balance});}else{d.accounts.push({id:makeId(),name,type,balance});}})){
            clearAccountForm();renderAccounts();renderHome();showToast('Account saved');
        }
    }catch(e){alert(e.message);}
}
function deleteAccount(id){
    if(!state)return;const a=state.accounts.find(a=>a.id===id);if(!a)return;
    if(state.transactions.some(t=>t.accountId===id||t.destinationAccountId===id)){alert('This account has transaction history. Keep it or undo its transactions first.');return;}
    if(!confirm('Delete '+a.name+' and remove its recorded balance from SHMONEY?'))return;
    if(mutate(d=>{d.accounts=d.accounts.filter(a=>a.id!==id);})) {if(editingAccountId===id)clearAccountForm();renderAccounts();renderHome();showToast('Account deleted');}
}

// Transaction form and ledger
function setDateField(){ $('transaction-date').value=localDate();$('transaction-date').max=localDate(); }
function fillAccountSelects(){
    if(!state)return;
    const source=$('transaction-account');const old=source.value; source.replaceChildren(new Option('Select Account',''));
    for(const a of state.accounts)source.add(new Option(a.name+' - '+formatRupiah(a.balance),a.id));
    if(state.accounts.some(a=>a.id===old))source.value=old;
    updateTransferFields();
}
function updateTransferFields(){
    const type=$('transaction-type').value;const from=$('transaction-account').value;const dest=$('destination-account');const old=dest.value;
    $('transaction-pocket-group').hidden=type!=='expense';$('transfer-destination').hidden=type!=='transfer';$('category-group').hidden=type==='transfer';
    dest.replaceChildren(new Option('Select Destination',''));
    if(state) for(const a of state.accounts)if(a.id!==from)dest.add(new Option(a.name+' - '+formatRupiah(a.balance),a.id));
    if(old!==from&&state?.accounts.some(a=>a.id===old))dest.value=old;
}
function categoriesFor(type){return [...new Set([...(CATEGORIES[type]||[]),...(state?.transactions||[]).filter(t=>t.type===type).map(t=>t.category)])];}
function updateCategoryOptions(){
    const type=$('transaction-type').value;const select=$('transaction-category');const last=select.value;select.replaceChildren();
    if(type==='transfer'){select.add(new Option('Transfer','Transfer'));}else{for(const c of categoriesFor(type))select.add(new Option(c,c));select.add(new Option('+ Custom Category','__custom__'));if([...select.options].some(o=>o.value===last))select.value=last;}
    toggleCustomCategory();
}
function toggleCustomCategory(){$('custom-category-group').hidden=$('transaction-type').value==='transfer'||$('transaction-category').value!=='__custom__';}
function saveTransaction(){
    if(!refreshMonth())return;
    try{
        const type=$('transaction-type').value;const accountId=$('transaction-account').value;const destinationId=$('destination-account').value;const amount=amountInput($('transaction-amount'),false);
        const day=$('transaction-date').value; if(!validDay(day)||day>localDate())throw new Error('Select a valid transaction date.');
        const pocket = type==='expense'?$('transaction-pocket').value:null;
        if(type==='expense'&&!Object.hasOwn(POCKETS,pocket))throw new Error('Choose a budget pocket.');
        let category=$('transaction-category').value;if(category==='__custom__'){category=$('custom-category').value.trim();if(!category||category==='__custom__')throw new Error('Enter a category name.');}
        category=canonicalCategory(category,type);const note=$('transaction-note').value.trim();
        if(!['expense','income','transfer'].includes(type))throw new Error('Select a valid transaction type.');
        const date=day===localDate()?new Date():new Date(day+'T12:00:00');
        if(mutate(d=>{
            const from=d.accounts.find(a=>a.id===accountId);if(!from)throw new Error('Select an account.');
            const to=type==='transfer'?d.accounts.find(a=>a.id===destinationId):null;
            if(type==='transfer'&&(!to||to.id===from.id))throw new Error('Select a different destination.');
            if(type!=='income'&&from.balance<amount)throw new Error('Insufficient balance.');
            if(type==='income')from.balance=checkMoney(from.balance+amount);else from.balance-=amount;
            if(to)to.balance=checkMoney(to.balance+amount);
            d.transactions.unshift({id:makeId(),type,pocket,accountId:from.id,accountName:from.name,destinationAccountId:to?.id??null,destinationAccountName:to?.name??null,category,amount,note,date:date.toISOString(),day});
        })){
            $('transaction-amount').value='';$('transaction-note').value='';$('custom-category').value='';$('transaction-type').value='expense';$('transaction-pocket').value='main';$('transaction-category').value='Food & Drink';fillAccountSelects();updateCategoryOptions();$('transaction-category').value='Food & Drink';toggleCustomCategory();renderHome();loadBudgetFields();renderAccounts();renderReports();showPage('home');showToast('Transaction saved');
        }
    }catch(e){alert(e.message);}
}
function undoTransaction(id){
    if(!refreshMonth())return;const t=state.transactions.find(t=>t.id===id);if(!t)return;
    if(!confirm('Undo this recorded transaction? Check balances if you edited them manually.'))return;
    if(mutate(d=>{
        const tx=d.transactions.find(t=>t.id===id);const from=d.accounts.find(a=>a.id===tx.accountId);const to=tx.type==='transfer'?d.accounts.find(a=>a.id===tx.destinationAccountId):null;
        if(!from||(tx.type==='transfer'&&!to))throw new Error('An account involved in this transaction no longer exists.');
        if(tx.type==='income'){if(from.balance<tx.amount)throw new Error('Insufficient balance to undo income.');from.balance-=tx.amount;}else{from.balance=checkMoney(from.balance+tx.amount);}
        if(to){if(to.balance<tx.amount)throw new Error('Insufficient destination balance to undo transfer.');to.balance-=tx.amount;}
        d.transactions=d.transactions.filter(x=>x.id!==id);
    })){renderAccounts();renderHome();loadBudgetFields();renderReports();showToast('Transaction undone');}
}

// Reports and category limits
function chartItem(parent,label,value,percent,caption,color){
    const item=node('div',undefined,'chart-item');const heading=node('div',undefined,'chart-label');heading.append(node('span',label),node('strong',value));
    const track=node('div',undefined,'chart-track');const bar=node('div',undefined,'chart-bar');bar.style.width=Math.max(0,Math.min(100,percent))+'%';if(color)bar.style.backgroundColor=color;track.append(bar);item.append(heading,track,node('p',caption,'chart-caption'));parent.append(item);
}
function categoryTotals(txs){const totals=new Map();for(const t of txs)if(t.type==='expense')totals.set(t.category,checkMoney((totals.get(t.category)||0)+t.amount));return totals;}
function renderReports(){
    if(!state)return;const monthInput=$('report-month');if(!MONTH_KEY.test(monthInput.value))monthInput.value=activeMonth;
    const month=monthInput.value;const txs=monthTransactions(month).slice().sort((a,b)=>b.day.localeCompare(a.day)||Date.parse(b.date)-Date.parse(a.date));
    const income=sumAmounts(txs.filter(t=>t.type==='income').map(t=>t.amount));const expenses=sumAmounts(txs.filter(t=>t.type==='expense').map(t=>t.amount));
    setMoney('report-income',income);setMoney('report-expenses',expenses);setMoney('report-net',income-expenses,true);
    const opening=state.budgets[month]?.openingExpenses||0;$('report-opening-note').hidden=!opening;$('report-opening-note').textContent='Budget also includes '+formatRupiah(opening)+' of earlier, unitemized expenses. Charts show recorded transactions only.';
    const list=$('transaction-list');list.replaceChildren();if(!txs.length)list.append(node('p','No transactions in this month.','empty'));
    for(const t of txs){
        const card=node('div',undefined,'transaction-card');const details=node('div',undefined,'details');
        details.append(node('h3',t.note||t.category),node('p',t.type==='transfer'?t.accountName+' → '+t.destinationAccountName:t.accountName+' • '+t.category+(t.type==='expense'?' • '+POCKETS[t.pocket]:'')),node('p',t.day.split('-').reverse().join('/')));
        const amount=node('p',(t.type==='expense'?'-':t.type==='income'?'+':'')+formatRupiah(t.amount),'transaction-amount '+t.type);
        const undo=button('Undo','delete-account undo',()=>undoTransaction(t.id));card.append(details,amount,undo);list.append(card);
    }
    const totals=categoryTotals(txs);const chart=$('category-chart');chart.replaceChildren();
    if(!expenses)chart.append(node('p','No expenses recorded.','empty'));else for(const [name,amount] of [...totals.entries()].sort((a,b)=>b[1]-a[1])){const percent=amount/expenses*100;chartItem(chart,name,formatRupiah(amount),percent,percent.toFixed(1)+'%');}
    const limits=Object.entries(state.budgets[month]?.categoryLimits||{});const limitSection=$('category-limit-report');const progress=$('category-limit-progress');progress.replaceChildren();limitSection.hidden=limits.length===0;
    for(const [name,limit] of limits){const spent=totals.get(name)||0;const pct=spent/limit*100;chartItem(progress,name,pct.toFixed(1)+'%',pct,formatRupiah(spent)+' / '+formatRupiah(limit),pct>=100?'#dc2626':pct>=80?'#d97706':'#163d32');}
}
function renderCategoryLimits(){
    if(!state)return;const limits=currentBudget().categoryLimits;const select=$('limit-category');const old=select.value;select.replaceChildren();
    const categories=[...new Set([...categoriesFor('expense'),...Object.keys(limits)])];for(const c of categories)select.add(new Option(c,c));if(categories.includes(old))select.value=old;
    populateLimitAmount();const list=$('category-limit-list');list.replaceChildren();
    for(const [category,limit] of Object.entries(limits)){const row=node('div',undefined,'card-meta');row.append(node('p',category),node('strong',formatRupiah(limit)));list.append(row);}
}
function populateLimitAmount(){if(!state)return;const v=currentBudget().categoryLimits[$('limit-category').value];$('category-limit-amount').value=Number.isSafeInteger(v)?v.toLocaleString('id-ID'):'';}
function saveCategoryLimit(){
    if(!refreshMonth())return;
    try{const category=$('limit-category').value;const amount=amountInput($('category-limit-amount'));if(!category)throw new Error('Select a category.');
        if(mutate(d=>{const limits=new Map(Object.entries(d.budgets[activeMonth].categoryLimits));if(amount===0)limits.delete(category);else limits.set(category,amount);d.budgets[activeMonth].categoryLimits=Object.fromEntries(limits);})){renderCategoryLimits();renderHome();renderReports();showToast(amount?'Category limit saved':'Category limit removed');}
    }catch(e){alert(e.message);}
}

// Backup: validate complete data before a single atomic replacement.
function exportBackup(){
    if(!state){alert('Data cannot be read. Existing storage has not been changed.');return;}
    const backup={app:'SHMONEY',version:2,exportedAt:new Date().toISOString(),data:state};
    const url=URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}));
    const link=node('a');link.href=url;link.download='SHMONEY-Backup-'+localDate()+'.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
async function restoreBackup(input){
    const file=input.files?.[0];if(!file)return;
    try{
        const backup=JSON.parse(await file.text());if(!recordObject(backup)||backup.app!=='SHMONEY')throw new Error('Choose a valid SHMONEY backup.');
        let next;if(backup.version===1)next=legacyToState(backup.data);else if(backup.version===2)next=normalizeState(backup.data);else throw new Error('Unsupported backup version.');
        ensureBudget(next,monthNow());
        if(!confirm('Replace current SHMONEY data with this backup? Export the current data first if needed.'))return;
        storeState(next);showToast('Backup restored');location.reload();
    }catch(e){alert('Restore failed. Existing data was not replaced: '+e.message);}
    finally{input.value='';}
}

// Navigation and startup
function showPage(page){
    if(!document.getElementById(page))return;
    refreshMonth();
    for(const el of document.querySelectorAll('.page'))el.hidden=el.id!==page;
    for(const b of document.querySelectorAll('nav button')){if(b.dataset.page===page)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}
    if(page==='accounts')renderAccounts();
    if(page==='transactions'&&state){setDateField();fillAccountSelects();updateCategoryOptions();}
    if(page==='reports')renderReports();
    if(page==='settings'){loadBudgetFields();renderCategoryLimits();}
    window.scrollTo({top:0,behavior:'auto'});
}
function init(){
    try{
        state=loadState(); activeMonth=monthNow(); ensureBudget(state,activeMonth);
        const normalized=normalizeState(state);const serialized=JSON.stringify(normalized);
        if(lastSerialized!==serialized)storeState(normalized);else state=normalized;
    }catch(e){state=null;$('storage-warning').hidden=false;$('storage-warning').textContent='Data could not be opened. No existing data was removed. Restore a valid backup from Settings. '+e.message;for(const id of ['add-account','save-transaction','save-budget','save-category-limit'])$(id).disabled=true;}
    for(const id of ['account-balance','transaction-amount','category-limit-amount',...Object.keys(POCKETS).map(k=>k+'-pocket')])$(id).addEventListener('input',()=>{formatInput($(id));if(id.endsWith('-pocket'))updateAllocationPreview();});
    $('save-budget').addEventListener('click',saveBudget);$('add-account').addEventListener('click',saveAccount);$('cancel-edit').addEventListener('click',()=>clearAccountForm());
    $('account-form').addEventListener('toggle',()=>{if(!$('account-form').open&&editingAccountId!==null)clearAccountForm(false);});
    $('save-transaction').addEventListener('click',saveTransaction);$('transaction-type').addEventListener('change',()=>{updateTransferFields();updateCategoryOptions();if($('transaction-type').value==='expense')$('transaction-pocket').value='main';});
    $('transaction-account').addEventListener('change',updateTransferFields);$('transaction-category').addEventListener('change',()=>{toggleCustomCategory();if($('transaction-type').value==='expense'&&$('transaction-category').value==='Subscription')$('transaction-pocket').value='subscription';});
    $('report-month').addEventListener('change',renderReports);$('limit-category').addEventListener('change',populateLimitAmount);$('save-category-limit').addEventListener('click',saveCategoryLimit);
    $('export-data').addEventListener('click',exportBackup);$('import-data').addEventListener('click',()=>$('backup-file').click());$('backup-file').addEventListener('change',event=>restoreBackup(event.target));
    for(const b of document.querySelectorAll('nav button'))b.addEventListener('click',()=>showPage(b.dataset.page));
    if(state){renderHome();renderAccounts();loadBudgetFields();setDateField();fillAccountSelects();updateCategoryOptions();renderCategoryLimits();$('report-month').value=activeMonth;renderReports();}
    window.addEventListener('focus',refreshMonth); document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshMonth();});
    setInterval(()=>{if(!document.hidden)refreshMonth();},60000);
    if('serviceWorker' in navigator)navigator.serviceWorker.register('./sw.js').catch(error=>console.warn('Service worker unavailable:',error));
}
init();
