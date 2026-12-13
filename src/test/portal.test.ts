import { describe,it,expect } from 'vitest';
import { cancelOwn,ownAppointments,mockAppointments,promotionState,validPromotion,isBlocked,type Promotion } from '@/lib/portal';
describe('portal owner isolation',()=>{
 it('shows only own appointments',()=>{const rows=mockAppointments('2026-12-13');expect(ownAppointments(rows,'customer-demo').map(r=>r.id)).toEqual(['AW-1042','AW-1039','AW-1045']);expect(ownAppointments(rows,'stranger')).toEqual([])});
 it('cannot cancel someone else appointment',()=>{const rows=mockAppointments('2026-12-13');expect(cancelOwn(rows,'customer-demo','AW-1043')).toEqual(rows)});
 it('cancels own upcoming appointment without modifying others',()=>{const rows=mockAppointments('2026-12-13');const next=cancelOwn(rows,'customer-demo','AW-1042');expect(next.find(r=>r.id==='AW-1042')?.status).toBe('Geannuleerd');expect(next.find(r=>r.id==='AW-1043')?.status).toBe('Aangevraagd')});
 it('does not cancel a completed appointment',()=>{const rows=mockAppointments('2026-12-13');expect(cancelOwn(rows,'customer-demo','AW-1039')).toEqual(rows)});
});
const promo:Promotion={id:'p1',name:'Test',discount:10,start:'2026-12-01',end:'2026-12-31',services:['Diep clean interieur'],active:true,reference:150};
describe('promotion rules',()=>{
 it('automatically expires after end date',()=>{expect(promotionState(promo,'2027-01-01')).toBe('Verlopen');expect(promotionState(promo,'2026-12-31')).toBe('Actief')});
 it('honors active flag and future start',()=>{expect(promotionState({...promo,active:false},'2026-12-13')).toBe('Inactief');expect(promotionState(promo,'2026-11-30')).toBe('Gepland')});
 it('excludes carwash formulas',()=>{expect(validPromotion(promo)).toBe(true);for(const name of ['Essential','Comfort','Exterieur','Compleet','Premium'])expect(validPromotion({...promo,services:[name]})).toBe(false)});
 it('validates discount, date range and selected services',()=>{expect(validPromotion({...promo,discount:101})).toBe(false);expect(validPromotion({...promo,end:'2026-11-30'})).toBe(false);expect(validPromotion({...promo,services:[]})).toBe(false)});
});
describe('agenda blocks',()=>{
 it('blocks all slots in inclusive vacation range',()=>{const rows=[{id:'1',start:'2026-12-10',end:'2026-12-13',time:'',reason:'Vakantie'}];expect(isBlocked(rows,'2026-12-13','09:00')).toBe(true);expect(isBlocked(rows,'2026-12-14','09:00')).toBe(false)});
 it('blocks only the specified time',()=>{const rows=[{id:'1',start:'2026-12-13',end:'2026-12-13',time:'09:00',reason:'Onderhoud'}];expect(isBlocked(rows,'2026-12-13','09:00')).toBe(true);expect(isBlocked(rows,'2026-12-13','10:00')).toBe(false)});
});
