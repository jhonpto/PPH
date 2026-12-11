const fs=require('fs'),ts=require('typescript'),vm=require('vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/App.tsx','utf8');
let extracted='const categoryOf=(s)=>s.category||"service";\n';
for(const name of ['receiptParts','periodReport','servicePaid','serviceOutstanding','duplicatePayload']){
 const start=source.indexOf('function '+name+'('); const next=source.indexOf('\nfunction ',start+1); extracted+=source.slice(start,next<0?undefined:next)+'\n';
}
const js=ts.transpile(extracted,{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React});
const ctx={};vm.createContext(ctx);vm.runInContext(js,ctx);
const services=[{id:'a',store_id:'s',service_date:'2026-10-01',amount:50},{id:'b',store_id:'s',service_date:'2026-10-01',amount:450,category:'shop_part'},{id:'c',store_id:'s',service_date:'2026-11-01',amount:200,category:'supplier_part'}];
const payments=[{id:'p',store_id:'s',paid_at:'2026-11-20',amount:450}];
const data={services,payments,allocations:[{id:'1',payment_id:'p',service_id:'a',amount:50},{id:'2',payment_id:'p',service_id:'b',amount:450}]};
for(const [cat,gross,cash,discount,open] of [['service',5000,4500,500,0],['shop_part',45000,40500,4500,0],['supplier_part',20000,0,0,20000]]){
 const r=ctx.periodReport(services.filter(s=>(s.category||'service')===cat),payments,data,cat);
 assert.equal(r.production.reduce((n,x)=>n+x.gross,0),gross);assert.equal(r.cashTotal,cash);assert.equal(r.production.reduce((n,x)=>n+x.discount,0),discount);assert.equal(r.production.reduce((n,x)=>n+x.open,0),open);
}
assert.equal(ctx.periodReport([],payments,data,'shop_part').cashTotal,40500);
assert.equal(ctx.periodReport(services,[],data,'shop_part').cashTotal,0);
assert.equal(ctx.duplicatePayload(services[1]).category,'shop_part');assert.equal(ctx.duplicatePayload(services[0]).category,'service');
console.log('PASS: categories, mixed payment, discount, cross-month receipts, outstanding, legacy and duplication');
