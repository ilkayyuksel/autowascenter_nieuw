import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import type { Appointment } from '@/lib/portal';
import { euros, formatDuration, serviceDurations, totalDuration, type DurationTable, type VehicleId } from '@/lib/booking';
import { demoBooking } from '@/lib/demo-catalog';

const { services } = demoBooking;

export function Modal({ title, description, children, onClose }: { title: string; description: string; children: ReactNode; onClose: () => void }) {
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="booking-dialog-overlay" />
        <Dialog.Content className="portal-modal">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>{description}</Dialog.Description>
          {children}
          <Dialog.Close className="button outline-dark">Sluiten</Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`status-badge status-${status.toLowerCase().replaceAll(' ', '-')}`}>{status}</span>;
}

export function appointmentDuration(item: Appointment, durations: DurationTable = serviceDurations): number | null {
  const ids = item.services.map((name) => services.find((service) => service.name === name)?.id ?? name);
  return totalDuration(ids, item.vehicleId as VehicleId, durations, item.location);
}

export function AppointmentDetail({ item, durations = serviceDurations }: { item: Appointment; durations?: DurationTable }) {
  const rows: [string, string][] = [
    ['Reservatie', item.id],
    ['Klant', item.name],
    ['Contact', `${item.email} · ${item.phone}`],
    ['Voertuig', item.vehicle],
    ['Diensten', item.services.join(', ')],
    ['Moment', `${item.date} · ${item.time}`],
    ['Behandelingsduur', formatDuration(appointmentDuration(item, durations))],
    ['Locatie', item.location],
    ['Prijs incl. btw', euros(item.price)],
    ['Status', item.status],
  ];
  return <dl className="appointment-details">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
