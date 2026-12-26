// Export d'une sortie ou des points en fichier GPX, envoyé par la feuille
// de partage du téléphone (AirDrop, mail, Drive, Navionics…).
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as db from './db';
import { catchesSummary, parseCatches, toGPX } from './geo';

function safeName(s: string) {
  return s.replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '_') || 'export';
}

async function shareText(fileName: string, content: string) {
  const file = new File(Paths.cache, fileName);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(content);
  if (!(await Sharing.isAvailableAsync())) throw new Error('Partage indisponible sur cet appareil');
  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/gpx+xml',
    UTI: 'com.topografix.gpx',
    dialogTitle: 'Exporter',
  });
}

export async function exportTripGPX(tripId: string, shared = false) {
  const trip = shared ? db.getSharedTrip(tripId) : db.getTrip(tripId);
  if (!trip) return;
  const points = shared ? db.getSharedTripPoints(tripId) : db.getTripPoints(tripId);
  const name = trip.name ?? 'Sortie';
  const prises = catchesSummary(parseCatches(trip.catches));
  const desc = [trip.description, prises ? `Prises : ${prises}` : ''].filter(Boolean).join('\n');
  await shareText(`${safeName(name)}.gpx`, toGPX({ name, points, description: desc || undefined }));
}

export async function exportWaypointsGPX() {
  const waypoints = db.listWaypoints();
  await shareText('Mes_points.gpx', toGPX({ name: 'Mes points', waypoints }));
}
