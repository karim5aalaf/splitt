// Shapes returned by the Splitt API. Money values are EGP numbers computed by the server.

export type Role = 'passenger' | 'driver' | 'admin';
export type Gender = 'male' | 'female';

export interface Fare {
  currency: 'EGP';
  /** Everything the driver is paid by the passengers: the shared fare plus any extras. */
  total: number;
  /** The shared fare (split exactly in two). */
  sharedTotal?: number;
  /** Half of the shared fare. */
  perPassenger: number;
  /** All passengers' own extras (second drop-off, home pickup). */
  extras?: number;
  /** The viewing passenger's own extra, and what they pay in total (half + their extra). */
  myExtra?: number | null;
  myShare?: number;
  passengerServiceFee: number;
  platformFee: number;
  driverNet: number;
}

export interface Area { id: number; name: string; governorate?: string; lat?: number; lng?: number }
export interface Destination { id: number; name: string; address?: string | null; lat: number; lng: number }
export interface CheckpointRef {
  id: number; name: string; landmark?: string | null; lat?: number; lng?: number; area?: { id: number; name: string }; photoUrl?: string | null;
}
export interface Reputation { rating: number | null; ratingCount: number; completedRides: number; reliability: number | null }
export type PaymentMethod = 'cash' | 'wallet';
export type LegalDocId = 'terms' | 'privacy' | 'driver';
export interface LegalDocument { doc: LegalDocId; version: string; language: string; title: string; sections: { title: string; body: string }[] }

export interface Recurring {
  id: number; destination: { id: number; name: string }; area: { id: number; name: string }; arrivalTime: string;
  flexMinutes: number; womenOnly: boolean; weekdays: number[]; isActive: boolean; lastPostedFor: string | null;
  returnArrivalTime: string | null; pickupMode: 'checkpoint' | 'home'; partner: { partnershipId: number; name: string } | null;
}

/** Two passengers who ride together every week on the given weekdays. */
export interface Partnership {
  id: number; status: 'proposed' | 'active'; direction: 'incoming' | 'outgoing'; partner: { id: number; name: string };
  weekdays: number[]; destination: { id: number; name: string } | null; arrivalTime: string | null; createdAt: string;
}

export interface Wallet {
  currency: 'EGP'; balance: number; paymentMethod: PaymentMethod; provider: string; sandbox: boolean;
  transactions: { id: number; kind: string; label: string; amount: number; rideId: number | null; createdAt: string; paidFromReservation?: number }[];
}

export interface SharedTrip {
  sharedBy: string; status: RideStatus; travelDate: string; arrivalTime: string; pickupTime: string;
  pickupMode?: 'checkpoint' | 'home';
  checkpoint: { name: string; landmark: string | null; area: string; lat: number; lng: number } | null;
  destination: { name: string; lat: number; lng: number };
  driver: { firstName: string; vehicle: string; plateNumber: string } | null;
  timeline: { event: string; at: string }[]; updatedAt: string;
}

export interface Meta {
  timezone: string;
  /** Home pickup pricing (EGP): extra km × perKm, rounded up to roundTo, at least minimum. */
  homePickup?: { minimum: number; roundTo: number; perKm: number; switchLockMinutes: number };
  nearbyDestinationKm?: number;
  /** Demo server: trip steps are allowed at any time. */
  demoMode?: boolean;
  /** Lateness rules (minutes, EGP) for the live timers. */
  lateness?: { passengerFreeMinutes: number; passengerNoShowMinutes: number; perMinute: number; driverFreeMinutes: number;
    driverCancelMinutes: number; driverNoShowFine: number; strikeWindowDays: number };
  dropoffFreeKm?: number;
  today: string;
  /** Dates with at least one bookable arrival slot (12 hours to 7 days ahead). */
  bookableDates: string[];
  arrivalSlots: string[];
  slotMinutes: number;
  /** Arrivals before this instant can no longer be booked (now + 12 hours). */
  earliestBookableAt: string;
  /** First bookable arrival slot (HH:MM) on each bookable date. */
  earliestSlotByDate: Record<string, string>;
  bookingMinHoursAhead: number;
  bookingMaxDaysAhead: number;
  driverVisibleMinutes: number;
  platformFeePerRide: number;
  checkpointArrivalLeadMinutes: number;
  passengerArrivalLeadMinutes: number;
  driverAcceptCutoffMinutes: number;
  areas: Area[];
  destinations: Destination[];
  checkpoints: { id: number; name: string; landmark: string | null; areaId: number; lat?: number; lng?: number }[];
  /** Map service on the server: 'google' (key set), 'osm' (free OpenStreetMap) or 'offline'. */
  maps?: { provider: 'google' | 'osm' | 'offline'; staticImages: boolean };
}

export interface Profile {
  id: number;
  role: Role;
  fullName: string;
  phone: string;
  email?: string | null;
  gender: Gender;
  dateOfBirth: string;
  nationalIdMasked: string;
  nationalId?: string;
  verificationStatus: 'pending' | 'approved' | 'rejected';
  verificationNote?: string | null;
  documents: { type: string; uploadedAt: string }[];
  missingDocuments: string[];
  homeArea?: Area | null;
  /** Remembered from the last home-pickup booking (private). */
  savedHome?: { lat: number; lng: number; address: string | null } | null;
  language: 'en' | 'ar';
  paymentMethod: PaymentMethod;
  walletBalance: number;
  reputation: Reputation | null;
  pendingLegal: { doc: LegalDocId; version: string; title: { en: string; ar: string } }[];
  acceptedLegal: { doc: LegalDocId; version: string; acceptedAt: string }[];
  driver?: {
    licenseNumber: string;
    licenseExpiry: string;
    vehicle: Vehicle;
    serviceAreas: Area[];
    /** A renewed licence or new car waiting for an admin. */
    pendingChanges?: ('license' | 'vehicle')[];
  };
  isActive?: boolean;
}

export interface Vehicle {
  make: string; model: string; year: number; color: string; plateNumber: string;
  frontPassengerSeats: number; rearSeats: number;
}

export interface PassengerSummary { displayName: string; gender: Gender; verified: boolean; reputation?: Reputation }

export interface PublicRequest {
  id: number;
  passenger: PassengerSummary;
  destination: Destination;
  travelDate: string;
  /** When the passenger wants to arrive (HH:MM). */
  arrivalTime: string;
  /** Estimated pickup (HH:MM); fixed once matched. */
  pickupTime: string | null;
  /** Others can join until this instant (12 hours before arrival). */
  bookableUntil: string;
  flexMinutes: number;
  womenOnly: boolean;
  area: Area;
  proposedCheckpoint: CheckpointRef | null;
  estimatedFare: Fare | null;
  createdAt: string;
}

/** Two drop-offs (destinations up to 3 km apart): who is dropped first and how far the second goes on. */
export interface DropoffInfo {
  youAreDroppedFirst: boolean;
  first: { id: number; name: string };
  second: { id: number; name: string };
  secondLegKm: number;
  freeKm: number;
}

/** The viewer's pickup in a possible pair: meeting point or home, the order and their home charge. */
export interface PairPickup {
  mode: 'checkpoint' | 'home' | 'spot';
  order: number;
  stops: number;
  homeFare: number;
  partnerAtHome: boolean;
  pickupTime: string | null;
}

export interface FeedItem extends PublicRequest {
  pairPreview: { checkpoint: CheckpointRef; distancesKm: number[]; fare: Fare; dropoff: DropoffInfo | null; pickup: PairPickup; minutesFromMyTime: number; pickupTime: string };
  myJoinRequest: { id: number; status: string } | null;
}

export interface OwnRequest extends PublicRequest {
  status: 'open' | 'matched' | 'completed' | 'cancelled' | 'expired';
  pickupMode: 'checkpoint' | 'home';
  homeAddress: string | null;
  /** Set on the way back of a round trip: the outbound request. */
  returnOf: number | null;
  statusReason: string | null;
  recurringId: number | null;
  pendingIncoming: number;
  pendingOutgoing: number;
  sharedRide: { id: number; status: RideStatus; hasDriver: boolean; missed?: boolean } | null;
}

export interface JoinRequest {
  id: number;
  direction: 'incoming' | 'outgoing';
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'superseded' | 'expired';
  myRequestId: number;
  otherPassenger: PassengerSummary;
  otherArea: Area;
  destination: Destination;
  myDestination: Destination;
  dropoff: DropoffInfo | null;
  pickup: PairPickup;
  travelDate: string;
  arrivalTime: string;
  pickupTime: string | null;
  proposedCheckpoint: CheckpointRef;
  fare: Fare;
  createdAt: string;
}

export type RideStatus = 'awaiting_driver' | 'driver_assigned' | 'driver_arrived' | 'in_progress' | 'completed' | 'cancelled' | 'expired';

export interface Ride {
  id: number;
  status: RideStatus;
  statusReason: string | null;
  /** Who cancelled, seen from the viewer: 'me', 'driver' or the other 'passenger'. */
  cancelledBy: 'me' | 'driver' | 'passenger' | null;
  cancelledAt: string | null;
  /** This passenger's way back of a round trip (picked up where they are). */
  wayBack?: boolean;
  /** Until this time a cancelled partner's request reopens for someone else to join. */
  rematchUntil: string;
  passengerCount: number;
  destination: Destination;
  /** The viewing passenger's own destination. */
  myDestination: Destination | null;
  /** Drop-offs in driving order (one when both go to the same place). */
  dropoffs: { order: number; destination: Destination; passengerIds: number[]; droppedAt: string | null }[];
  /** Pickups in driving order. A home's position/address is null unless the viewer may see it. */
  pickups: { order: number; kind: 'checkpoint' | 'home' | 'spot'; at: string; name: string | null; lat: number | null; lng: number | null;
    checkpointId: number | null; passengerIds: number[]; arrivedAt: string | null }[];
  /** First pickup of the trip (the driver's start); pickupTime is the viewer's own. */
  firstPickupTime: string;
  pickupChange?: { allowed: boolean; until: string; partnerAtHome: boolean };
  /** Driver only: what to do now (arrive at pickup n, mark passengers, start, drop off n, complete, wait, cancel). */
  nextStep?: { action: 'arrive' | 'mark' | 'start' | 'dropoff' | 'complete' | 'wait' | 'cancel'; stop?: number; last?: boolean; passengerIds?: number[] } | null;
  checkpoint: CheckpointRef;
  travelDate: string;
  /** The arrival time both passengers chose (HH:MM) and its instant. */
  arrivalTime: string;
  arrivalAt: string | null;
  /** Pickup (HH:MM, Cairo) and its instant: worked back from the arrival time with a safety margin. */
  pickupTime: string;
  departureAt: string;
  checkpointArrivalAt: string;
  passengerArriveBy: string;
  /** Drivers see the ride from this instant (2 hours before pickup). */
  opensToDriversAt: string;
  /** EGP Splitt adds when no driver took the ride 45 minutes before pickup. */
  driverBonus: number;
  distanceKm: number;
  estDurationMin: number;
  fare: Fare;
  /** The viewing passenger has a live trip link. */
  tripShared?: boolean;
  requiredSeats: { front: number; rear: number };
  womenOnly: boolean;
  soloStatus: 'pending' | 'accepted' | 'declined' | null;
  soloDeadline: string | null;
  seating: {
    passengerId: number; name: string; gender: Gender; seat: 'front' | 'rear'; fareShare: number; extraFare: number; homeFare: number; lateFee: number; driverLateComp: number; pickupMode: 'checkpoint' | 'home' | 'spot'; pickupOrder: number; pickupAt: string;
    destinationId: number; dropoffOrder: number; paymentStatus: string;
    paymentMethod: PaymentMethod; boardStatus: 'pending' | 'boarded' | 'no_show'; noShowFee: number; reputation: Reputation; phone?: string; isMe: boolean;
  }[];
  driver: { id: number; name: string; phone?: string; vehicle: Vehicle; reputation: Reputation } | null;
  timeline: { event: string; detail: string | null; at: string }[];
  myRatings: { rateeId: number; stars: number }[];
  mySeat?: { seat: 'front' | 'rear'; fareShare: number; paymentMethod: PaymentMethod; boardStatus: string;
    pickupMode: 'checkpoint' | 'home' | 'spot'; pickupOrder: number; pickupAt: string; homeFare: number; dropoffFare: number; homeAddress: string | null;
    lateFee: number; driverLateComp: number };
  /** Passenger: the driver is 15+ minutes late to the first pickup, so cancelling is free. */
  driverLateCancel?: boolean;
  acceptBy?: string;
  timeConflict?: boolean;
  /** Passenger waiting to be picked up: where the driver is now (fresh positions only). */
  driverLocation?: { lat: number; lng: number; at: string; distanceKm: number | null } | null;
  /** Driver: the phone shares its position with waiting passengers from this time. */
  shareLocationFrom?: string;
}

export interface NotificationItem {
  id: number; type: string; title: string; body: string;
  data: { rideId?: number; requestId?: number; matchRequestId?: number };
  read: boolean; createdAt: string;
}

export type SupportCategory = 'ride' | 'lost_item' | 'payment' | 'safety' | 'account' | 'other';
export interface SupportTicket {
  id: number; category: SupportCategory; rideId: number | null; status: 'open' | 'answered' | 'closed';
  createdAt: string; updatedAt: string;
  messages: { id: number; fromTeam: boolean; body: string; createdAt: string }[];
  user?: { id: number; name: string; phone: string; role: Role };
}
export interface SupportContacts { phone: string | null; whatsapp: string | null; email: string | null }

export interface LicenseDetails { licenseNumber: string; licenseExpiry: string }
export interface VehicleDetails { vehicleMake: string; vehicleModel: string; vehicleYear: number; vehicleColor: string; plateNumber: string }
export interface DriverChange {
  id: number; kind: 'license' | 'vehicle'; details: LicenseDetails & VehicleDetails;
  status: 'pending' | 'approved' | 'rejected'; note: string | null; createdAt: string; decidedAt: string | null;
  driver?: { id: number; name: string; phone: string }; current?: Partial<LicenseDetails & VehicleDetails>;
}

export type ReceiptLineKey = 'half_fare' | 'full_fare' | 'home_pickup' | 'extra_dropoff' | 'late_fee' | 'service_fee'
  | 'passenger_paid' | 'no_show_fee' | 'bonus' | 'splitt_fee' | 'late_comp_paid';
/** A completed trip's receipt (passenger) or trip statement (driver). Amounts in EGP. */
export interface Receipt {
  kind: 'passenger' | 'driver';
  number: string; rideId: number; travelDate: string; startedAt: string | null; completedAt: string | null; distanceKm: number;
  driver: { name: string; vehicle: string; plateNumber: string };
  lines: { key: ReceiptLineKey; amount: number; name?: string; method?: PaymentMethod }[];
  total: number;
  passengerName?: string;
  pickup?: { kind: 'home' | 'checkpoint'; name: string | null; time: string };
  destination?: string;
  paymentMethod?: PaymentMethod;
  lateCompensation?: number;
  pickupTime?: string;
  cashCollected?: number;
  feeStatus?: 'due' | 'settled' | null;
}
