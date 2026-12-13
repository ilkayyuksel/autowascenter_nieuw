import { z } from 'zod';
const label=z.string().trim().min(1,'Vul alle verplichte velden in.').max(100,'Gebruik maximaal 100 tekens.');
const phone=z.string().trim().max(30).regex(/^[+\d\s()./-]+$/,'Vul een geldig telefoonnummer in.').refine(v=>v.replace(/\D/g,'').length>=8,'Vul een geldig telefoonnummer in.');
export const profileSchema=z.object({name:label,email:z.string().trim().email('Vul een geldig e-mailadres in.').max(255),phone,vehicle:label});
export const bookingDetailsSchema=profileSchema.omit({vehicle:true}).extend({car:label,notes:z.string().trim().max(2000)});
export const dateSchema=z.string().regex(/^\d{4}-\d{2}-\d{2}$/,'Vul een geldige datum in.').refine(v=>{const d=new Date(v+'T12:00:00');return Number.isFinite(d.getTime())&&d.getFullYear()===Number(v.slice(0,4))&&d.getMonth()+1===Number(v.slice(5,7))&&d.getDate()===Number(v.slice(8,10))},'Vul een geldige datum in.');
export const timeSchema=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/,'Vul een geldig tijdstip in.');
export const priceValue=z.coerce.number().finite().min(0,'Een prijs kan niet negatief zijn.');
export function validMatrixValue(value:string){if(value.trim()==='Op aanvraag')return true;if(!value.trim())return false;return priceValue.safeParse(value.replace(',','.')).success;}
export const appointmentSchema=z.object({name:label,email:z.string().trim().email('Vul een geldig e-mailadres in.').max(255),phone,vehicle:label,vehicleId:label,date:dateSchema,time:timeSchema,price:priceValue,services:z.array(label).min(1,'Kies minstens één dienst.'),location:z.enum(['Detailcenter','Op locatie']),status:z.enum(['Aangevraagd','Bevestigd','In behandeling','Afgerond','Geannuleerd'])});
export const blockSchema=z.object({start:dateSchema,end:dateSchema,time:z.union([z.literal(''),timeSchema]),reason:label}).refine(b=>b.end>=b.start,'De einddatum moet op of na de startdatum liggen.');
export const serviceSchema=z.object({name:label,kind:z.enum(['Dienst','Pakket','Extra']),category:label,description:z.string().trim().min(1).max(2000),photo:z.union([z.literal(''),z.url().refine(v=>v.startsWith('https://'),'Gebruik een veilige https-link.')])});
export const durationInputSchema=z.string().trim().refine(value=>value===''||(/^\d+$/.test(value)&&Number(value)>0&&Number(value)<=1440),'Vul een duur in hele minuten in, tussen 1 en 1440.');
export function validDurationInputs(values:string[],bookable:boolean,required:boolean[]){
 if(values.some(value=>!durationInputSchema.safeParse(value).success))return false;
 return !bookable||required.every((isRequired,index)=>!isRequired||values[index]?.trim()!=='');
}
export const gallerySchema=z.object({name:label,category:label,kind:label,afterUrl:z.union([z.literal(''),z.url().refine(v=>v.startsWith('https://'),'Gebruik een veilige https-link.')])});
export const zoneSchema=z.object({name:label,areas:z.string().trim().min(1,'Vul postcodes of gemeenten in.').max(1000),fee:priceValue,order:z.coerce.number().int().min(1,'De sorteervolgorde begint bij 1.').max(999),active:z.boolean()});
export function normalizedPostcode(value:string){return value.replace(/\D/g,'').slice(0,4);}
export function validSettings(phoneValue:string,kilometers:string,zoneValues:string[]){return phone.safeParse(phoneValue).success&&/^\d+$/.test(kilometers)&&zoneValues.every(v=>v.trim()!==''&&priceValue.safeParse(v).success);}

/** Contact details of a detailing request. A later Clerk session may prefill these fields. */
export const bookingCustomerSchema = z.object({
  firstName: z.string().trim().min(1, "Vul je voornaam in.").max(60, "Gebruik maximaal 60 tekens."),
  lastName: z.string().trim().min(1, "Vul je familienaam in.").max(80, "Gebruik maximaal 80 tekens."),
  email: z.string().trim().min(1, "Vul je e-mailadres in.").email("Vul een geldig e-mailadres in.").max(255),
  phone: z.string().trim().min(1, "Vul je telefoonnummer in.").pipe(phone),
  notes: z.string().trim().max(1000, "Gebruik maximaal 1000 tekens."),
});
export type BookingCustomer = z.infer<typeof bookingCustomerSchema>;

/** First error message per field, for inline form errors. */
export function fieldErrors(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  const errors: Record<string, string> = {};
  if (result.success || !result.error) return errors;
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? "");
    if (key && !errors[key]) errors[key] = issue.message;
  }
  return errors;
}
