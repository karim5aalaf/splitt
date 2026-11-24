/**
 * Seating rules (brief section 7).
 *   male + female  → female rear, male front
 *   male + male    → one front, one rear (Passenger A — the request creator — takes the front, D13)
 *   female + female→ both rear
 *
 * @param {{id:number, gender:'male'|'female'}} a  passenger who created the original request
 * @param {{id:number, gender:'male'|'female'}} b  passenger who joined
 */
export function assignSeats(a, b) {
  for (const p of [a, b]) {
    if (p.gender !== 'male' && p.gender !== 'female') throw new Error('Passenger gender is required for seating.');
  }
  let seats;
  if (a.gender === 'female' && b.gender === 'female') {
    seats = [
      { passengerId: a.id, seat: 'rear' },
      { passengerId: b.id, seat: 'rear' },
    ];
  } else if (a.gender !== b.gender) {
    const male = a.gender === 'male' ? a : b;
    const female = a.gender === 'female' ? a : b;
    seats = [
      { passengerId: male.id, seat: 'front' },
      { passengerId: female.id, seat: 'rear' },
    ];
  } else {
    seats = [
      { passengerId: a.id, seat: 'front' },
      { passengerId: b.id, seat: 'rear' },
    ];
  }
  return {
    seats,
    requiredFront: seats.filter((s) => s.seat === 'front').length,
    requiredRear: seats.filter((s) => s.seat === 'rear').length,
  };
}

/** True if the vehicle has enough passenger seats of each kind for the arrangement. */
export function vehicleFits(vehicle, requiredFront, requiredRear) {
  return vehicle.front_passenger_seats >= requiredFront && vehicle.rear_seats >= requiredRear;
}
