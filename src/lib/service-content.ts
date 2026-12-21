import type { BookingLocation } from './booking';
import { demoBooking } from './demo-catalog';

/** Admin demo only: the seeded price board, never the live catalogue. */
const { services, vehicles } = demoBooking;

export const serviceDescriptions: Record<string, string> = {
  interior: 'Dieptereiniging van het interieur, met aandacht voor bekleding en moeilijk bereikbare plekken.',
  exterior: 'Dieptereiniging van het exterieur met aandacht voor teer, vliegroest en kleibehandeling.',
  seats: 'Gerichte dieptereiniging van de zetels. Op locatie alleen samen met een andere exclusieve dienst.',
  engine: 'Reiniging van de motorruimte. Vanafprijs volgens het prijsbord.',
  odour: 'Een behandeling om het interieur op te frissen; bespreek de oorzaak van geuren vooraf.',
  residue: 'Stickers, lijmresten en veel hondenharen verwijderen. Prijs op aanvraag.',
  'polish-1': 'Eén stap polijsten voor meer glans, vanafprijs volgens grootte en staat van de lak.',
  'polish-1-coat': 'Eén stap polijsten met coating. Op locatie is een overdekte, stofvrije garage vereist.',
  'polish-2': 'Twee stappen polijsten, afgestemd op oppervlakkige krasjes en de staat van de lak.',
  'polish-2-coat': 'Twee stappen polijsten met coating. Vanafprijs volgens grootte en staat van de lak.',
  'polish-3': 'Drie stappen polijsten voor een intensieve lakverzorging. Vanafprijs volgens het prijsbord.',
  'polish-3-coat': 'Drie stappen polijsten met coating. Werkplek en gewenste afwerking worden vooraf besproken.',
  wheels: 'Velgen coating. Op locatie uitsluitend in een overdekte, stofvrije garage.',
  glass: 'Ruiten coating vanaf de prijs op het prijsbord. Op locatie is een overdekte, stofvrije garage vereist.',
};

export type ServiceKind = 'Dienst' | 'Pakket' | 'Extra';
export type ManagedService = {
  id: string;
  name: string;
  kind: ServiceKind;
  category: string;
  description: string;
  photo: string;
  visible: boolean;
  bookable: boolean;
  active: boolean;
  from: boolean;
  onRequest: boolean;
  availability: Record<string, boolean>;
};

export const serviceLocations: BookingLocation[] = ['Detailcenter', 'Op locatie'];
export const availabilityKey = (vehicleId: string, location: BookingLocation) => `${vehicleId}-${location}`;

export const initialServiceCatalog: ManagedService[] = services.map((service) => ({
  id: service.id,
  name: service.name,
  kind: service.category === 'Extra behandelingen' ? 'Extra' : service.id.endsWith('-coat') ? 'Pakket' : 'Dienst',
  category: service.category,
  description: serviceDescriptions[service.id] ?? service.name,
  photo: '',
  visible: true,
  bookable: true,
  active: true,
  from: service.from,
  onRequest: service.onRequest ?? false,
  availability: Object.fromEntries(
    vehicles.flatMap((vehicle) => serviceLocations.map((location) => [availabilityKey(vehicle.id, location), true])),
  ),
}));

export const serviceCategories = ['Dieptereiniging', 'Extra behandelingen', 'Polijsten en coating'];
export const galleryCategories = ['Carwash', 'Detailing'];
