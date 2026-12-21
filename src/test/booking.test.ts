import { describe, expect, it } from 'vitest';
import { availableSlots } from '@/lib/booking';
import { demoBooking } from '@/lib/demo-catalog';
/** The seeded price board through the same model the website builds from the API catalogue. */
const { priceFor, quoteFor, serviceErrors, services, suggestZone, toggleService, zones, outsideServiceArea } = demoBooking;
const service=(id:string)=>{const s=services.find(s=>s.id===id);if(!s)throw new Error('Missing service');return s};
describe('price board and exclusive booking rules',()=>{
 it('has no standard carwash service',()=>expect(services.some(s=>/carwash|essential|comfort|premium/i.test(s.name))).toBe(false));
 it('allows multiple suitable services',()=>expect(toggleService(['interior'],'exterior')).toEqual(['interior','exterior']));
 it('replaces incompatible polishing packages',()=>expect(toggleService(['interior','polish-1'],'polish-2-coat')).toEqual(['interior','polish-2-coat']));
 it('requires a main service with on-location extras',()=>{expect(serviceErrors(['seats'],'compact','Op locatie',false).join(' ')).toContain('alleen samen');expect(serviceErrors(['interior','seats'],'compact','Op locatie',false)).toEqual([])});
 it('requires covered dust-free garage for every on-location coating',()=>{for(const s of services.filter(s=>s.coating))expect(serviceErrors([s.id],'compact','Op locatie',false).join(' ')).toContain('stofvrije garage');expect(serviceErrors(['polish-1-coat'],'compact','Detailcenter',false)).toEqual([])});
 it('minimum €150 excludes the travel surcharge',()=>{expect(quoteFor(['exterior'],'compact','Op locatie','coast').total).toBe(149);expect(serviceErrors(['exterior'],'compact','Op locatie',false).join(' ')).toContain('€150');expect(serviceErrors(['interior'],'compact','Op locatie',false)).toEqual([])});
 it.each([['local',0],['waasland',15],['cities',30],['central',45],['coast',60]] as const)('applies board zone %s',(zone,fee)=>{expect(quoteFor(['interior'],'compact','Op locatie',zone).fee).toBe(fee);expect(zones.find(z=>z.id===zone)?.fee).toBe(fee)});
 it('does not charge travel at Detailcenter',()=>expect(quoteFor(['interior'],'compact','Detailcenter','coast').fee).toBe(0));
 it.each([['compact',149,165],['suv',179,199],['large',209,229]] as const)('uses exact interior board prices for %s',(vehicle,center,onLocation)=>{expect(priceFor(service('interior'),vehicle,'Detailcenter')).toBe(center);expect(priceFor(service('interior'),vehicle,'Op locatie')).toBe(onLocation)});
 it.each([['exterior',79,89,false],['seats',69,79,false],['engine',55,59,true],['odour',69,75,false],['polish-1',299,329,true],['polish-1-coat',549,599,true],['polish-2',499,549,true],['polish-2-coat',799,879,true],['polish-3',699,769,true],['polish-3-coat',999,1099,true],['wheels',249,275,false],['glass',59,65,true]] as const)('preserves board prices and from flag for %s',(id,center,onLocation,from)=>{expect(priceFor(service(id),'compact','Detailcenter')).toBe(center);expect(priceFor(service(id),'compact','Op locatie')).toBe(onLocation);expect(service(id).from).toBe(from)});
 it('adds exact prices with no fabricated scaling',()=>{expect(quoteFor(['interior','exterior'],'suv','Op locatie','cities').total).toBe(318);expect(priceFor(service('polish-2'),'large','Detailcenter')).toBe(499)});
 it('preserves on-request prices instead of reporting zero as a price',()=>{expect(priceFor(service('residue'),'compact','Detailcenter')).toBeNull();for(const s of services)expect(priceFor(s,'camper','Op locatie')).toBeNull();expect(quoteFor(['residue'],'compact','Detailcenter','').onRequest).toBe(true)});
 it('unknown postcode is not silently free',()=>{expect(suggestZone('9999')).toBe('');expect(suggestZone('abc')).toBe('');expect(suggestZone('9100')).toBe('local');expect(suggestZone('2000')).toBe('cities')});
 it('mock availability includes unavailable days',()=>{expect(availableSlots('2026-12-14')).toEqual([]);expect(availableSlots('2026-12-15')).toEqual(['10:00','13:30','16:00'])});
});
import { durationFor, totalDuration, formatDuration } from '@/lib/booking';
describe('durations and service area',()=>{
 it('reports no duration until the owner configures one',()=>{expect(durationFor('interior','compact')).toBeNull();expect(totalDuration(['interior'],'compact')).toBeNull()});
 it('sums configured durations per vehicle',()=>{const t={interior:{compact:180},exterior:{compact:90}};expect(totalDuration(['interior','exterior'],'compact',t)).toBe(270);expect(totalDuration(['interior'],'suv',t)).toBeNull()});
 it('flags postcodes outside the five zones',()=>{expect(outsideServiceArea('3500')).toBe(true);expect(outsideServiceArea('9100')).toBe(false);expect(outsideServiceArea('91')).toBe(false)});
 it('supports separate location durations without inventing a fallback',()=>{const t={interior:{compact:{Detailcenter:120,'Op locatie':150}}};expect(durationFor('interior','compact',t,'Detailcenter')).toBe(120);expect(durationFor('interior','compact',t,'Op locatie')).toBe(150);expect(totalDuration(['interior'],'compact',t,'Op locatie')).toBe(150);expect(durationFor('interior','suv',t,'Detailcenter')).toBeNull()});
 it('formats configured durations in hours and minutes',()=>{expect(formatDuration(null)).toBe('Duur niet ingesteld');expect(formatDuration(45)).toBe('45 min');expect(formatDuration(120)).toBe('2 u');expect(formatDuration(150)).toBe('2 u 30 min')});
});
