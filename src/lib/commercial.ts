import { z } from 'zod';
import { links } from './site.ts';
const name = z.string().trim().min(1, 'Vul dit veld in.').max(100, 'Gebruik maximaal 100 tekens.');
const email = z.string().trim().email('Vul een geldig e-mailadres in.').max(255);
const phone = z.string().trim().min(6, 'Vul een telefoonnummer in.').max(30).regex(/^[+\d\s()./-]+$/, 'Controleer je telefoonnummer.').refine(v=>v.replace(/\D/g,'').length>=8,'Vul een geldig telefoonnummer in.');
export const businessServices = ['Wagenparkreiniging aan vaste prijs per wagen', 'Maandelijkse serviceformule', 'Voorbereiding van leasewagens', 'Tweedehandswagens verkoopklaar maken'] as const;
/** Short explanation per business service, in the same order as businessServices. */
export const businessServiceDetails = ['Je hele wagenpark verzorgd tegen een vaste, vooraf afgesproken prijs per wagen. Geen verrassingen op de factuur.', 'Een vaste frequentie per maand, afgestemd op het gebruik van je voertuigen. Inhoud en tarief leggen we samen vast.', 'Een verzorgd interieur en exterieur bij de levering, een bestuurderswissel of de inlevering van een leasewagen.', 'Een propere, verzorgde presentatie van je occasion voor de foto, de bezichtiging en de overdracht.'] as const;
export const frequencies = ['Eenmalig', 'Wekelijks', 'Maandelijks', 'In overleg'] as const;
export const quoteSchema = z.object({ company: name, contact: name, email, phone, count: z.coerce.number().int('Vul een geheel aantal in.').min(1, 'Vul minstens één voertuig in.').max(100000), vehicle: name, services: z.array(z.enum(businessServices)).min(1, 'Kies minstens één dienstverlening.'), frequency: z.enum(frequencies), information: z.string().trim().max(2000) });
export const contactSchema = z.object({ name, email, phone: z.union([z.literal(''), phone]), subject: name, message: z.string().trim().min(1, 'Vul je bericht in.').max(2000) });
export const giftSchema = z.object({ amount: z.coerce.number().finite().positive('Kies een bedrag groter dan nul.').refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001, 'Gebruik maximaal twee decimalen.'), recipient: name, sender: name, email, message: z.string().trim().max(500) });
export function formErrors(error: z.ZodError) { return Object.fromEntries(error.issues.map(i => [String(i.path[0]), i.message])); }
// Kept as named exports for existing imports; the values live in site.ts.
export const googleMapsUrl = links.maps;
export const googleReviewUrl = links.reviews;
