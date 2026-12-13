import { useState, type FormEvent } from 'react';
import { Check, Mail, MapPinned, Pencil, Plus } from 'lucide-react';
import { durationFor, euros, formatDuration, type BookingLocation, type DurationTable, type VehicleId } from '@/lib/booking';
import { zoneSchema } from '@/lib/demo-validation';
import { initialEnquiries, initialTravelZones, type Enquiry, type EnquiryType, type TravelZone } from '@/lib/portal';
import { availabilityKey, serviceLocations, type ManagedService } from '@/lib/service-content';
import { Modal, StatusBadge } from './portal-ui';

type VehicleRow = { id: string; name: string };

export function ServiceConfigurationFields({ service, vehicles, durations }: { service?: ManagedService | undefined; vehicles: VehicleRow[]; durations: DurationTable }) {
  return (
    <fieldset className="service-configuration">
      <legend>Beschikbaarheid en behandelingsduur</legend>
      <p>Vul hele minuten in, zonder standaardwaarde. Voor een boekbare dienst is de duur verplicht bij elke beschikbare combinatie. Twee locaties mogen een verschillende duur hebben.</p>
      <div className="duration-editor-scroll">
        <div className="duration-editor" role="group" aria-label="Duur per voertuig en locatie">
          <div className="duration-editor-head"><strong>Voertuigcategorie</strong>{serviceLocations.map((location) => <strong key={location}>{location}</strong>)}</div>
          {vehicles.map((vehicle) => (
            <div className="duration-editor-row" key={vehicle.id}>
              <strong>{vehicle.name}</strong>
              {serviceLocations.map((location) => {
                const key = availabilityKey(vehicle.id, location);
                const minutes = service ? durationFor(service.id, vehicle.id as VehicleId, durations, location) : null;
                return (
                  <div className="duration-location" key={location}>
                    <label className="booking-checkbox">
                      <input type="checkbox" name={`available-${key}`} defaultChecked={service?.availability[key] ?? true} />
                      <span>Beschikbaar</span>
                    </label>
                    <label>
                      <span>Duur in minuten</span>
                      <input
                        type="number"
                        min="1"
                        max="1440"
                        step="1"
                        inputMode="numeric"
                        name={`duration-${key}`}
                        aria-label={`Duur ${vehicle.name} ${location}`}
                        defaultValue={minutes ?? ''}
                        placeholder="Niet ingesteld"
                      />
                    </label>
                    <small>{formatDuration(minutes)}</small>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

export function DurationOverview({ catalog, vehicles, durations }: { catalog: ManagedService[]; vehicles: VehicleRow[]; durations: DurationTable }) {
  return (
    <section className="portal-panel">
      <div className="portal-section-heading"><div><h2>Behandelingsduren</h2><p>Per voertuigcategorie, voor Detailcenter en op locatie.</p></div></div>
      <div className="portal-table duration-overview">
        <table>
          <thead><tr><th>Dienst</th>{vehicles.map((vehicle) => <th key={vehicle.id}>{vehicle.name}</th>)}</tr></thead>
          <tbody>{catalog.map((service) => <tr key={service.id}>
            <td><strong>{service.name}</strong><small>{service.bookable ? 'Boekbaar' : 'Niet boekbaar'}</small></td>
            {vehicles.map((vehicle) => <td key={vehicle.id}>{serviceLocations.map((location) => {
              const available = service.availability[availabilityKey(vehicle.id, location)] ?? false;
              return <span className="duration-table-value" key={location}><small>{location === 'Detailcenter' ? 'Centrum' : 'Locatie'} · {available ? 'beschikbaar' : 'niet beschikbaar'}</small>{available ? formatDuration(durationFor(service.id, vehicle.id as VehicleId, durations, location)) : '—'}</span>;
            })}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <p className="booking-info">Leeg blijft bewust “Duur niet ingesteld”. Open een dienst bij Diensten &amp; pakketten om de minuten in te vullen.</p>
    </section>
  );
}

const emptyZone: TravelZone = { id: '', name: '', areas: '', fee: 0, active: true, order: 6 };

export function TravelZoneManager() {
  const [zones, setZones] = useState(initialTravelZones);
  const [editing, setEditing] = useState<TravelZone | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const data = new FormData(event.currentTarget);
    const parsed = zoneSchema.safeParse({
      name: String(data.get('name') ?? ''),
      areas: String(data.get('areas') ?? ''),
      fee: Number(data.get('fee')),
      order: Number(data.get('order')),
      active: data.has('active'),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Controleer de zone.');
      return;
    }
    const item = { ...parsed.data, id: editing.id || `zone-${Date.now()}` };
    setZones((current) => editing.id ? current.map((zone) => zone.id === editing.id ? item : zone) : [...current, item]);
    setEditing(null);
    setNotice('Verplaatsingszone aangepast in deze demo. De publieke postcodeberekening is niet gewijzigd.');
  }

  return (
    <>
      <div className="admin-page-heading"><div><h2>Verplaatsingszones</h2><p>Gemeenten of postcodes, toeslag, actieve status en volgorde.</p></div><button className="button" onClick={() => { setError(''); setEditing({ ...emptyZone, order: zones.length + 1 }); }}><Plus size={16} />Zone toevoegen</button></div>
      {notice && <p className="portal-feedback" role="status">{notice}</p>}
      <div className="portal-table zone-table"><table><thead><tr><th>Volgorde</th><th>Zone</th><th>Postcodes of gemeenten</th><th>Toeslag</th><th>Status</th><th /></tr></thead><tbody>
        {[...zones].sort((a, b) => a.order - b.order).map((zone) => <tr key={zone.id}><td>{zone.order}</td><td><strong>{zone.name}</strong></td><td>{zone.areas}</td><td>{euros(zone.fee)}</td><td><StatusBadge status={zone.active ? 'Actief' : 'Inactief'} /></td><td><button className="text-link" onClick={() => { setError(''); setEditing(zone); }}><Pencil size={14} />Bewerken</button></td></tr>)}
      </tbody></table></div>
      <div className="booking-info"><MapPinned size={18} /> Dit is een afzonderlijke beheerdemo. Bestaande prijsbordzones blijven ongewijzigd op de publieke website.</div>
      {editing && <Modal title={editing.id ? 'Verplaatsingszone bewerken' : 'Verplaatsingszone toevoegen'} description="Alle wijzigingen zijn tijdelijk en uitsluitend voor deze demonstratie." onClose={() => setEditing(null)}>
        <form className="portal-editor" onSubmit={save} key={editing.id || 'new'}>
          <label className="booking-field">Zonenaam<input name="name" required maxLength={100} defaultValue={editing.name} /></label>
          <label className="booking-field">Postcodes of gemeenten<textarea name="areas" required maxLength={1000} rows={3} defaultValue={editing.areas} /></label>
          <div className="form-row"><label className="booking-field">Toeslag inclusief btw<input name="fee" type="number" min="0" step="0.01" required defaultValue={editing.fee} /></label><label className="booking-field">Sorteervolgorde<input name="order" type="number" min="1" max="999" step="1" required defaultValue={editing.order} /></label></div>
          <label className="booking-checkbox"><input type="checkbox" name="active" defaultChecked={editing.active} /><span>Zone actief</span></label>
          {error && <p className="booking-warning" role="alert">{error}</p>}
          <button className="button">Zone toepassen in demo</button>
        </form>
      </Modal>}
    </>
  );
}

const enquiryFilters: ('Alle' | EnquiryType)[] = ['Alle', 'Contactformulier', 'Bedrijfsofferte', 'Cadeaubonaanvraag'];

export function EnquiriesInbox() {
  const [items, setItems] = useState(initialEnquiries);
  const [filter, setFilter] = useState<(typeof enquiryFilters)[number]>('Alle');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = items.find((item) => item.id === selectedId);
  const visible = items.filter((item) => filter === 'Alle' || item.type === filter);

  function setStatus(id: string, status: Enquiry['status']) {
    setItems((current) => current.map((item) => item.id === id ? { ...item, status } : item));
  }

  return (
    <>
      <div className="booking-info"><Mail size={18} /> Fictief postvak. De publieke formulieren versturen nog niets en er worden geen echte berichten ontvangen.</div>
      <div className="admin-toolbar"><div className="segmented enquiry-filters" role="group" aria-label="Filter aanvragen">{enquiryFilters.map((value) => <button key={value} className={filter === value ? 'active' : ''} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>)}</div><strong>{visible.length} aanvragen</strong></div>
      <div className="portal-table enquiry-table"><table><thead><tr><th>Referentie</th><th>Type</th><th>Afzender</th><th>Onderwerp</th><th>Ontvangen</th><th>Status</th><th /></tr></thead><tbody>
        {visible.map((item) => <tr key={item.id}><td><strong>{item.id}</strong></td><td>{item.type}</td><td>{item.name}<small>{item.email}</small></td><td>{item.subject}</td><td>{item.received}</td><td><StatusBadge status={item.status} /></td><td><button className="text-link" onClick={() => setSelectedId(item.id)}>Openen</button></td></tr>)}
      </tbody></table>{!visible.length && <p className="empty-state">Geen aanvragen in dit filter.</p>}</div>
      {selected && <Modal title={`${selected.id} · ${selected.subject}`} description={`${selected.type} · fictieve aanvraag, niet via een echt formulier ontvangen.`} onClose={() => setSelectedId(null)}>
        <dl className="appointment-details">{[['Afzender', selected.name], ['Contact', `${selected.email} · ${selected.phone}`], ['Ontvangen', selected.received], ['Status', selected.status]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <div className="enquiry-message"><strong>Bericht</strong><p>{selected.message}</p></div>
        {selected.status !== 'Beantwoord' && <button className="button" onClick={() => setStatus(selected.id, 'Beantwoord')}><Check size={16} />Markeer als beantwoord</button>}
        {selected.status === 'Nieuw' && <button className="text-link" onClick={() => setStatus(selected.id, 'In behandeling')}>Zet in behandeling</button>}
      </Modal>}
    </>
  );
}
