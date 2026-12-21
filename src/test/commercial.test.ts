import { describe, expect, it } from 'vitest';
import { businessServices, contactSchema, giftSchema, quoteSchema } from '@/lib/commercial';
import { getRegionContent, regionFee, regionFor, regionHead, regionsFor } from '@/lib/regions';
import { demoBooking } from '@/lib/demo-catalog';
/** Regions as the website builds them from the (here: seeded) API catalogue. */
const regions = regionsFor(demoBooking.catalog);
const getRegion = (slug: string) => { const content = getRegionContent(slug); return content && regionFor(content, demoBooking.catalog); };
import { SITE_URL } from '@/lib/site';
describe('commercial demo validation',()=>{
 const quote={company:'Firma',contact:'Jan',email:'jan@example.be',phone:'0484 46 11 66',count:'3',vehicle:'Bestelwagens',services:[businessServices[0]],frequency:'Maandelijks',information:''};
 it('requires complete company details',()=>{expect(quoteSchema.safeParse(quote).success).toBe(true);expect(quoteSchema.safeParse({...quote,company:''}).success).toBe(false)});
 it('requires at least one vehicle and service',()=>{expect(quoteSchema.safeParse({...quote,count:0}).success).toBe(false);expect(quoteSchema.safeParse({...quote,count:1.5}).success).toBe(false);expect(quoteSchema.safeParse({...quote,services:[]}).success).toBe(false)});
 it('rejects invalid contact emails and empty messages',()=>{const input={name:'Jan',email:'jan@example.be',phone:'',subject:'Vraag',message:'Detailing'};expect(contactSchema.safeParse(input).success).toBe(true);expect(contactSchema.safeParse({...input,email:'fout'}).success).toBe(false);expect(contactSchema.safeParse({...input,message:' '}).success).toBe(false)});
 it('allows custom gift amounts with cents but not negative or invalid values',()=>{const gift={amount:72.5,recipient:'Sara',sender:'Jan',email:'sara@example.be',message:'Proficiat'};expect(giftSchema.safeParse(gift).success).toBe(true);for(const amount of [0,-1,NaN,Infinity,1.234])expect(giftSchema.safeParse({...gift,amount}).success).toBe(false)});
 it('requires recipient, sender and valid recipient email',()=>{const gift={amount:50,recipient:'Sara',sender:'Jan',email:'sara@example.be',message:''};for(const field of ['recipient','sender','email'])expect(giftSchema.safeParse({...gift,[field]:''}).success).toBe(false)});
});
describe('regional detailing pages',()=>{
 it('covers all requested cities with unique paths and primary copy',()=>{expect(regions).toHaveLength(22);for(const field of ['slug','intro','story','heading'] as const)expect(new Set(regions.map(r=>r[field])).size).toBe(22);expect(getRegion('onbekend')).toBeUndefined()});
 it.each([['antwerpen',30],['gent',30],['aalst',30],['mechelen',30],['brussel',45],['leuven',45],['brugge',60],['knokke-heist',60],['oostende',60],['sint-niklaas',0]] as const)('uses confirmed zone cost for %s',(slug,fee)=>{const region=getRegion(slug);if(!region)throw new Error('Missing region');expect(regionFee(region)).toBe(fee)});
 it.each(['dendermonde','sint-martens-latem','de-pinte','brasschaat','schoten','kapellen','tervuren','sint-genesius-rode','ukkel'])('uses the owner’s €30 zone for %s without changing the region name',slug=>{const region=getRegion(slug);if(!region)throw new Error('Missing region');expect(regionFee(region)).toBe(30)});
 it('never presents unconfirmed zones as free',()=>{const region=getRegion('tervuren');if(!region)throw new Error('Missing region');expect(regionFee({...region,zone:null})).toBeNull()});
 it('self-references canonical and provides unique metadata',()=>{for(const region of regions){const head=regionHead(region);expect(head.links[0]?.href).toBe(`${SITE_URL}/detailing/${region.slug}`);expect(head.meta.find(m=>'property' in m&&m.property==='og:url')?.content).toBe(`${SITE_URL}/detailing/${region.slug}`);}expect(new Set(regions.map(r=>regionHead(r).meta[0]?.title)).size).toBe(22)});
});
