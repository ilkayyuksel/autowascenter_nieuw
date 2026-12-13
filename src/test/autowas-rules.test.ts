import { describe, expect, it } from 'vitest';
import { serviceRules, validBookingDate } from '@/lib/autowas';
describe('Autowascenter service rules',()=>{
 it('carwash needs no appointment and is only at the establishment',()=>{expect(serviceRules.carwash.appointmentRequired).toBe(false);expect(serviceRules.carwash.locations).toEqual(['Vestiging']);});
 it('exclusive detailing requires appointment and offers both locations',()=>{expect(serviceRules.detailing.appointmentRequired).toBe(true);expect(serviceRules.detailing.locations).toEqual(['Detailcenter','Op locatie']);});
 it('booking cannot request a past or empty date',()=>{expect(validBookingDate('2026-12-12','2026-12-13')).toBe(false);expect(validBookingDate('','2026-12-13')).toBe(false);expect(validBookingDate('2026-12-13','2026-12-13')).toBe(true);expect(validBookingDate('2026-12-14','2026-12-13')).toBe(true);});
});
