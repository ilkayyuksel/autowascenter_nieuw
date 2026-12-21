import { resolveZone, type Catalog } from "../../packages/domain/src/index.ts";
import type { ZoneId } from "./booking";
import { media, pageHead } from "./autowas";

/**
 * Fixed regional directory with unique SEO copy per city (editorial content, stays in the website).
 * Zone and travel fee are NOT part of it: since F4.7 they come from the live postcode rules and
 * zones of the API (`regionFor`), with the same `resolveZone` the backend uses.
 */
export type RegionContent = {
  slug: string;
  name: string;
  postcode: string;
  heading: string;
  intro: string;
  story: string;
  focus: string;
  advice: string;
};
/**
 * zone: slug of the live zone; null = no fixed zone (travel cost on request, never zero);
 * undefined = the catalogue is unavailable right now (nothing is claimed about the cost).
 */
export type Region = RegionContent & {
  zone: ZoneId | null | undefined;
  fee: number | null | undefined;
};
const regionSource: RegionContent[] = [
  {
    slug: "antwerpen",
    name: "Antwerpen",
    postcode: "2000",
    heading: "Een verzorgde wagen, ook op je werk.",
    intro:
      "Je wagen laten detailen terwijl jij je dag verderzet? In Antwerpen bespreken we een exclusieve behandeling aan huis of op het werk. Niet een snelle wasbeurt, maar gerichte aandacht voor interieur, lak en afwerking.",
    story:
      "Bij een bedrijfswagen bekijken we bijvoorbeeld wat nodig is om de bekleding en contactoppervlakken opnieuw verzorgd te krijgen. Voor lakcorrectie bespreken we eerst de staat van de lak. Je gekozen pakket en de werkplek bepalen welke behandeling praktisch mogelijk is.",
    focus: "Detailing tijdens je werkdag",
    advice:
      "Vraag vooraf toestemming voor het gebruik van de werkplek als je op een bedrijfsparking wil laten behandelen.",
  },
  {
    slug: "gent",
    name: "Gent",
    postcode: "9000",
    heading: "Een fris interieur voor je dagelijkse ritten.",
    intro:
      "Van kruimels in de zetels tot een interieur dat een grondige opfrissing kan gebruiken: in Gent komt Autowascenter op afspraak naar een geschikte locatie. Je kiest zelf waar we de exclusieve detailing met jou bespreken.",
    story:
      "Dieptereiniging richt zich op de plekken die bij dagelijks gebruik minder aandacht krijgen. Vermeld bij je aanvraag de staat van de bekleding, eventuele geuren en de grootte van je wagen. Zo kunnen we je dienstkeuze beter afstemmen op wat je werkelijk nodig hebt.",
    focus: "Dieptereiniging van het interieur",
    advice:
      "Haal persoonlijke spullen uit je wagen en vermeld bijzondere materialen of hardnekkige vlekken bij je aanvraag.",
  },
  {
    slug: "brussel",
    name: "Brussel",
    postcode: "1000",
    heading: "Detailing op de plek die jou past.",
    intro:
      "Een afspraak voor exclusieve autoverzorging hoeft niet altijd een verplaatsing naar ons Detailcenter te betekenen. Voor Brussel bespreken we de mogelijkheden op jouw thuisadres of werkplek, met een helder onderscheid tussen behandeling en verplaatsing.",
    story:
      "Bij een gedeelde parking is de beschikbare werkruimte een belangrijk vertrekpunt. Geef aan of de wagen binnen of buiten staat en welke behandeling je wenst. Polijsten, dieptereiniging en bescherming vragen elk een geschikte omgeving; op locatie voeren we uitsluitend exclusieve behandelingen uit.",
    focus: "Een afspraak op een gedeelde werkplek",
    advice:
      "Controleer de toegang en toestemming van de gebouwbeheerder vóór je een behandeling op een gedeelde parking plant.",
  },
  {
    slug: "aalst",
    name: "Aalst",
    postcode: "9300",
    heading: "Verzorgd voor de volgende bestuurder.",
    intro:
      "Gaat je wagen binnenkort naar een nieuwe eigenaar of bestuurder? In Aalst kun je exclusieve detailing op locatie aanvragen om interieur en exterieur gericht te laten verzorgen vóór de overdracht.",
    story:
      "Een verkoopvoorbereiding is geen garantie op een hogere verkoopprijs. Het gaat om een verzorgde presentatie: een proper interieur, aandacht voor zichtbare vervuiling en een behandeling die past bij de lak. We bespreken samen welke diensten zinvol zijn voor jouw voertuig.",
    focus: "Voorbereiding op verkoop of overdracht",
    advice:
      "Vermeld wanneer de overdracht gepland is en welke delen van de wagen extra aandacht vragen.",
  },
  {
    slug: "mechelen",
    name: "Mechelen",
    postcode: "2800",
    heading: "Nieuwe aandacht voor je leasewagen.",
    intro:
      "Een leasewagen die dagelijks gebruikt wordt verdient een gerichte opfrissing. Voor Mechelen bespreken we detailing bij jou op locatie, bijvoorbeeld vóór een bestuurderswissel of als onderdeel van de verzorging van je bedrijfswagen.",
    story:
      "Met diep clean interieur en een passende exterieurbehandeling stel je een pakket samen op basis van de staat van je wagen. Detailing vervangt geen schadeherstel en houdt geen garantie in op een kosteloze lease-inlevering. Geef de gewenste afwerking duidelijk door bij je aanvraag.",
    focus: "Verzorging van bedrijfs- en leasewagens",
    advice:
      "Leg eventuele inleververeisten naast je dienstkeuze; schadeherstel is niet hetzelfde als detailing.",
  },
  {
    slug: "leuven",
    name: "Leuven",
    postcode: "3000",
    heading: "Meer aandacht voor de wagen die je elke dag gebruikt.",
    intro:
      "Voor detailing in Leuven hoef je niet te wachten op een bijzondere gelegenheid. Een intensieve interieurbehandeling of lakverzorging op een geschikte locatie kan je dagelijkse wagen opnieuw een verzorgde uitstraling geven.",
    story:
      "Vertel ons hoe je de wagen gebruikt en wat je graag anders ziet: de zetels, het tapijt, de lak of de afwerking. Voertuigtype en gekozen diensten bepalen samen de prijsindicatie. Uitvoering en planning stemmen we daarna persoonlijk met je af.",
    focus: "Een behandeling op maat van dagelijks gebruik",
    advice:
      "Kies gericht op de staat van je wagen in plaats van automatisch het grootste pakket te nemen.",
  },
  {
    slug: "brugge",
    name: "Brugge",
    postcode: "8000",
    heading: "Tijd voor een grondige lakverzorging.",
    intro:
      "Wil je meer doen dan het oppervlak van je wagen reinigen? In Brugge kun je exclusieve detailing op locatie aanvragen met aandacht voor dieptereiniging van het exterieur en een passende polijstbehandeling.",
    story:
      "De keuze tussen één, twee of drie stappen polijsten hangt samen met de staat van de lak en je gewenste afwerking. Combineer niet zomaar verschillende polijstpakketten: kies één aanpak en voeg waar nodig een geschikte extra behandeling toe. Voor coating is een overdekte, stofvrije garage noodzakelijk.",
    focus: "Lakverzorging en polijsten",
    advice:
      "Beschrijf doffe plekken of oppervlakkige krasjes; diepe schade vraagt mogelijk een andere aanpak dan polijsten.",
  },
  {
    slug: "knokke-heist",
    name: "Knokke-Heist",
    postcode: "8300",
    heading: "Jouw wagen, verzorgd tot in de afwerking.",
    intro:
      "Voor de wagen waar je graag mee rijdt, neem je graag wat extra tijd. In Knokke-Heist biedt Autowascenter op afspraak exclusieve detailing op een geschikte locatie, van gerichte lakverzorging tot een fris interieur.",
    story:
      "Wil je polijsten combineren met coating, geef dan niet alleen je wagen en pakket door maar ook de omstandigheden van de werkplek. Een bescherming aanbrengen vraagt een overdekte, stofvrije garage. Zonder die ruimte bespreken we een passende behandeling of een afspraak in het Detailcenter.",
    focus: "Polijsten met passende bescherming",
    advice: "Bevestig de beschikbare garage vóór je een coatingbehandeling op locatie selecteert.",
  },
  {
    slug: "oostende",
    name: "Oostende",
    postcode: "8400",
    heading: "Een frisse start voor je volgende rit.",
    intro:
      "Na veel kilometers kan je wagen een intensieve verzorging gebruiken. Voor Oostende bespreek je met Autowascenter detailing op locatie, met een pakket voor interieur of exterieur dat verder gaat dan een gewone wasbeurt.",
    story:
      "Neem bij je aanvraag de tijd om de vervuiling te beschrijven. Hondenharen, bekleding en lijmresten vragen niet dezelfde aanpak. Extra behandelingen worden op locatie gecombineerd met een andere exclusieve dienst; de minimale opdracht is {minimum} aan diensten, los van de verplaatsingskosten.",
    focus: "Gerichte verzorging na intensief gebruik",
    advice:
      "Vermeld specifieke vervuiling vooraf zodat je pakket niet alleen op het uiterlijk van de wagen wordt gekozen.",
  },
  {
    slug: "dendermonde",
    name: "Dendermonde",
    postcode: "9200",
    heading: "Een verzorgde bestelwagen maakt het verschil.",
    intro:
      "Een bestelwagen is vaak tegelijk werkplek en vervoermiddel. In Dendermonde kun je exclusieve detailing op locatie aanvragen voor een grondige verzorging van je cabine en de zichtbare afwerking van het voertuig.",
    story:
      "De voertuigcategorie heeft invloed op de prijsindicatie. Kies voor een grote SUV of bestelwagen als dat bij jouw voertuig past en omschrijf de staat van de cabine. Verzorging van een werkwagen is maatwerk; een extra behandeling zoals zetelreiniging kan onderdeel zijn van een ruimer detailingpakket.",
    focus: "Detailing van bestelwagens",
    advice:
      "Geef het formaat en de inrichting van je bestelwagen door. Laat de werkplek en de toegang tot je voertuig vooraf controleren.",
  },
  {
    slug: "lokeren",
    name: "Lokeren",
    postcode: "9160",
    heading: "Opfrissen na alle ritten met het gezin.",
    intro:
      "Een gezinswagen krijgt heel wat te verduren. Voor Lokeren bespreek je een exclusieve interieurbehandeling op jouw locatie, met aandacht voor zetels, tapijten en plekken die je bij een gewone schoonmaak overslaat.",
    story:
      "Kies diep clean interieur als basis en voeg alleen de extra behandelingen toe die je wagen nodig heeft. Vermeld bijvoorbeeld hondenharen of vlekken in de bekleding. De prijs hangt af van het voertuigtype en de gekozen diensten, niet alleen van de locatie waar de wagen staat.",
    focus: "Interieurverzorging van gezinswagens",
    advice:
      "Maak kinderzitjes en losse spullen vrij vóór de behandeling; bespreek bijzondere aandachtspunten bij je aanvraag.",
  },
  {
    slug: "beveren",
    name: "Beveren",
    postcode: "9120",
    heading: "Aandacht voor je wagen, zonder omweg.",
    intro:
      "In Beveren kun je een afspraak voor exclusieve detailing bij je thuis of op het werk bespreken. Je brengt je wensen samen in één aanvraag, van dieptereiniging tot een gerichte polijstbehandeling.",
    story:
      "Een goede afspraak begint met een duidelijke keuze: welke wagen, welke behandeling en welke werkplek? Exclusieve detailing komt naar je toe; voor een snelle wasbeurt rijd je vanuit Beveren zonder afspraak naar onze carwash aan de Raapstraat 34 in Sint-Niklaas.",
    focus: "Een duidelijke keuze tussen carwash en detailing",
    advice:
      "Controleer of je een intensieve behandeling nodig hebt; gewone wasbeurten zijn uitsluitend in de vestiging beschikbaar.",
  },
  {
    slug: "temse",
    name: "Temse",
    postcode: "9140",
    heading: "Detailing voor je eigen wagen of bedrijfsvoertuig.",
    intro:
      "Een personenwagen en een bedrijfsvoertuig hebben niet altijd dezelfde verzorging nodig. In Temse stem je exclusieve detailing op locatie af op het formaat, gebruik en de staat van je wagen.",
    story:
      "Bij je aanvraag kies je uit compact, SUV, grote SUV of bestelwagen, en caravan of mobilhome. Bij een groter voertuig kan dezelfde dienst een ander tarief hebben. Voor polijsten van een caravan of mobilhome volgt een prijs op aanvraag, zodat een onbekend bedrag niet als definitief tarief wordt voorgesteld.",
    focus: "Verzorging afgestemd op het voertuigtype",
    advice: "Selecteer de juiste categorie en beschrijf afwijkende afmetingen of materialen.",
  },
  {
    slug: "sint-niklaas",
    name: "Sint-Niklaas",
    postcode: "9100",
    heading: "Bij jou op locatie, of in ons Detailcenter.",
    intro:
      "Autowascenter vind je aan Raapstraat 34 in Sint-Niklaas. Naast een afspraak in het Detailcenter kun je exclusieve detailing op een geschikte locatie aanvragen. Zo kies je de omgeving die bij jouw behandeling past.",
    story:
      "De lokale zone ({localZone}) bedraagt {localFee} verplaatsing; het exacte adres blijft bepalend. Ook zonder verplaatsingstoeslag geldt op locatie een minimum van {minimum} aan diensten. Voor carwash kom je gewoon naar onze vestiging: zonder afspraak, nooit als gewone wasbeurt aan huis.",
    focus: "Detailcenter en lokale detailing",
    advice:
      "Heb je geen geschikte garage voor coating? Bespreek een afspraak in het Detailcenter aan Raapstraat 34.",
  },
  {
    slug: "sint-martens-latem",
    name: "Sint-Martens-Latem",
    postcode: "9830",
    heading: "Verfijnde zorg voor de lak die je wil behouden.",
    intro:
      "Wil je je wagen niet alleen proper, maar ook gericht laten verzorgen? Voor Sint-Martens-Latem bespreken we een exclusieve behandeling op locatie met aandacht voor lakcorrectie, afwerking en passende bescherming.",
    story:
      "Een polijstbehandeling wordt gekozen op basis van je wensen en de staat van de lak. Bescherming is een aparte afweging, met eisen aan de werkruimte. De verplaatsing wordt afzonderlijk vermeld, zodat je behandeling en zonekost duidelijk uit elkaar blijven.",
    focus: "Lakcorrectie en afwerking op maat",
    advice: "Vermeld bestaande lakbescherming en de beschikbare binnenruimte bij je aanvraag.",
  },
  {
    slug: "de-pinte",
    name: "De Pinte",
    postcode: "9840",
    heading: "Zorg voor de plekken die je elke rit ziet.",
    intro:
      "Dashboard, zetels en tapijten bepalen mee hoe je wagen aanvoelt. Voor De Pinte kun je detailing op locatie bespreken wanneer een gewone opfrissing niet meer volstaat en het interieur grondigere aandacht nodig heeft.",
    story:
      "Begin met de onderdelen waar je het meeste verschil wil zien. Diep clean interieur kan worden aangevuld met bijvoorbeeld zetelreiniging of ontgeuren, afhankelijk van je wagen. Een geurbehandeling is geen belofte dat elke oorzaak verdwenen is: geef mogelijke oorzaken vooraf mee.",
    focus: "Gerichte interieurzorg",
    advice:
      "Beschrijf geuren en vlekken zo concreet mogelijk. De zonekost staat los van de gekozen interieurbehandeling.",
  },
  {
    slug: "brasschaat",
    name: "Brasschaat",
    postcode: "2930",
    heading: "Een behandeling voor je zorgvuldig gekozen wagen.",
    intro:
      "Een wagen die je met aandacht hebt gekozen, wil je ook met aandacht verzorgen. Voor Brasschaat bespreekt Autowascenter exclusieve detailing op locatie, met een aanpak die past bij jouw lak, interieur en verwachtingen.",
    story:
      "Vertel wat je wil behouden of verbeteren: de glans, de bekleding of de dagelijkse afwerking. We vermijden een standaardpakket zonder naar de wagen te kijken. De tarieven van ons prijsbord zijn het vertrekpunt; de verplaatsingskost staat apart van je gekozen diensten.",
    focus: "Persoonlijke afstemming van je pakket",
    advice:
      "Vermeld gevoelige materialen en eerdere behandelingen, zodat de gekozen diensten daarbij kunnen aansluiten.",
  },
  {
    slug: "schoten",
    name: "Schoten",
    postcode: "2900",
    heading: "Fris vanbinnen, verzorgd vanbuiten.",
    intro:
      "Wil je interieur en exterieur samen laten aanpakken? In Schoten kun je meerdere geschikte exclusieve diensten op locatie combineren. Je ziet meteen hoe je dienstkeuze en voertuigcategorie de prijsindicatie bepalen.",
    story:
      "Een combinatie van diep clean interieur en exterieur kan worden aangevuld met een gerichte extra behandeling. Kies bij polijsten één pakket: verschillende stappenpakketten worden niet opgeteld. Controleer de beschikbare werkplek en bekijk de afzonderlijke zonekost bij je dienstkeuze.",
    focus: "Een gecombineerde detailingbehandeling",
    advice: "Noteer per onderdeel wat aandacht vraagt; zo stel je een gerichte combinatie samen.",
  },
  {
    slug: "kapellen",
    name: "Kapellen",
    postcode: "2950",
    heading: "Nieuwe glans voor je weekendwagen.",
    intro:
      "Ook een wagen die je niet dagelijks gebruikt kan baat hebben bij een verzorgde afwerking. Voor Kapellen bespreek je exclusieve detailing op locatie, gericht op de staat van je lak en de onderdelen die je wil laten behandelen.",
    story:
      "Kies niet automatisch een intensieve lakcorrectie. Eén, twee of drie stappen polijsten zijn verschillende keuzes, afgestemd op het gewenste resultaat. Voor velgen- of ruitencoating geldt op locatie eveneens de voorwaarde van een overdekte, stofvrije garage. De verplaatsingstoeslag staat afzonderlijk bij je behandeling.",
    focus: "Polijsten en gerichte coatingkeuzes",
    advice:
      "Geef door of je een bestaande coating hebt en welke bescherming je wil laten bespreken.",
  },
  {
    slug: "tervuren",
    name: "Tervuren",
    postcode: "3080",
    heading: "Een afspraak die begint met de juiste werkplek.",
    intro:
      "Detailing aan huis in Tervuren begint niet alleen bij de keuze van een dienst. De plaats waar de wagen staat is minstens zo belangrijk. Autowascenter bespreekt de behandeling op een geschikte thuis- of werklocatie.",
    story:
      "Geef bij je aanvraag aan of er een garage beschikbaar is en hoe de wagen bereikbaar is. Coating vraagt een overdekte, stofvrije ruimte; andere diensten worden afgestemd op de concrete situatie. De regionale toeslag staat los van de diensten en telt niet mee voor het minimum van {minimum}.",
    focus: "De werkplek voorbereiden",
    advice:
      "Beschrijf toegang, beschikbare ruimte en binnen- of buitenlocatie voordat je een echte afspraak vastlegt.",
  },
  {
    slug: "sint-genesius-rode",
    name: "Sint-Genesius-Rode",
    postcode: "1640",
    heading: "Een persoonlijke behandeling, helder voorbereid.",
    intro:
      "Voor detailing in Sint-Genesius-Rode kies je eerst wat jouw wagen nodig heeft. Daarna bespreken we de praktische uitvoering op locatie. Zo begint exclusieve autoverzorging met duidelijke wensen in plaats van een onpersoonlijke standaardkeuze.",
    story:
      "Vermeld voertuigtype, gewenste diensten en bijzonderheden in één aanvraag. De minimumopdracht op locatie blijft {minimum} aan diensten; de verplaatsing komt daar afzonderlijk bij. Het regionale bedrag wordt afzonderlijk vermeld, zodat je weet welk deel voor de behandeling geldt.",
    focus: "Een complete aanvraag voor maatwerk",
    advice:
      "Verzamel je aandachtspunten vooraf en bespreek de totale opdracht inclusief verplaatsing persoonlijk.",
  },
  {
    slug: "ukkel",
    name: "Ukkel",
    postcode: "1180",
    heading: "Exclusieve verzorging op jouw adres.",
    intro:
      "Voor Ukkel kun je Autowascenter contacteren voor detailing op je thuisadres of werkplek. We richten ons op intensieve verzorging zoals dieptereiniging en polijsten, niet op het aanbieden van gewone wasbeurten aan huis.",
    story:
      "Bij een woning met een gedeelde oprit of garage bespreek je eerst welke plek gebruikt kan worden. Een coatingbehandeling kan alleen in een overdekte, stofvrije garage. Je gekozen diensten bepalen de prijsindicatie; de verplaatsingskost voor Ukkel wordt afzonderlijk getoond.",
    focus: "Detailing op een thuisadres",
    advice:
      "Controleer vooraf of de gekozen ruimte beschikbaar is gedurende de volledige behandeling.",
  },
];
export const regionDirectory: readonly RegionContent[] = regionSource;
export function getRegionContent(slug: string) {
  return regionSource.find((r) => r.slug === slug);
}

/** Region with its live zone and fee; `catalog` null while the catalogue is unavailable. */
export function regionFor(
  content: RegionContent,
  catalog: Pick<Catalog, "zones" | "zoneRules"> | null,
): Region {
  if (!catalog) return fillCopy({ ...content, zone: undefined, fee: undefined }, null);
  const zone = resolveZone(catalog, content.postcode);
  return fillCopy(
    { ...content, zone: zone?.slug ?? null, fee: zone ? zone.feeCents / 100 : null },
    catalog,
  );
}

type CopyCatalog = Pick<Catalog, "zones" | "zoneRules"> &
  Partial<Pick<Catalog, "onSiteMinimumCents">>;
const amount = (cents: number) =>
  `€${Number.isInteger(cents / 100) ? cents / 100 : (cents / 100).toFixed(2).replace(".", ",")}`;

/**
 * The editorial copy names the on-site minimum and the local zone with placeholders, filled from
 * the live catalogue; without a catalogue it uses wording without an amount (never an old price).
 */
function fillCopy(region: Region, catalog: CopyCatalog | null): Region {
  const local = catalog?.zones.find((z) => z.slug === "local");
  const values: Record<string, string> = {
    minimum:
      catalog?.onSiteMinimumCents !== undefined
        ? amount(catalog.onSiteMinimumCents)
        : "het geldende minimumbedrag",
    localZone: local?.name.toLowerCase() ?? "rond ons detailcenter",
    localFee: local ? amount(local.feeCents) : "geen of een beperkte",
  };
  const fill = (text: string) =>
    text.replace(/\{(minimum|localZone|localFee)\}/g, (_, k: string) => values[k]!);
  return {
    ...region,
    intro: fill(region.intro),
    story: fill(region.story),
    advice: fill(region.advice),
    heading: fill(region.heading),
    focus: fill(region.focus),
  };
}
export function regionsFor(catalog: Pick<Catalog, "zones" | "zoneRules"> | null): Region[] {
  return regionSource.map((r) => regionFor(r, catalog));
}
/** Travel fee in euros; null when on request or unknown. */
export function regionFee(region: Region) {
  // Without a confirmed zone there is no fee: never presented as free.
  return region.zone ? (region.fee ?? null) : null;
}
/** Carwash is only promoted for Sint-Niklaas and the Waasland: the carwash itself is at Raapstraat 34. */
export function carwashNearby(region: Region) {
  return region.zone === "local" || region.zone === "waasland";
}
export function regionTitle(region: Region) {
  if (region.zone === "local") return `Carwash & detailing in ${region.name}`;
  return carwashNearby(region)
    ? `Detailing ${region.name} op locatie & carwash in Sint-Niklaas`
    : `Detailing ${region.name} – aan huis of op het werk`;
}
export function regionDescription(region: Region) {
  const focus = region.focus.toLowerCase();
  if (region.zone === "local")
    return `Carwash zonder afspraak aan de Raapstraat 34 en exclusieve detailing in Sint-Niklaas: in ons detailcenter of bij jou thuis${region.fee === 0 ? ", zonder verplaatsingskost" : ""}.`;
  // Unknown (catalogue unavailable): no claim about the travel cost at all.
  const travel =
    region.zone === undefined
      ? ""
      : region.fee === null || region.fee === undefined
        ? ", verplaatsing op aanvraag"
        : `, verplaatsing €${region.fee}`;
  return carwashNearby(region)
    ? `Detailing op locatie in ${region.name}: ${focus}${travel}. Carwash zonder afspraak in Sint-Niklaas.`
    : `Exclusieve detailing op locatie in ${region.name}: ${focus}. Dieptereiniging, polijsten en coating${travel}.`;
}
export function regionHead(region: Region) {
  return pageHead(regionTitle(region), regionDescription(region), {
    path: `/detailing/${region.slug}`,
    image: media.detail,
  });
}
