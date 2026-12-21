// Photos d'une sortie : prises avec l'appareil photo ou choisies dans la galerie,
// réduites (1600 px, JPEG) puis rangées dans le dossier de l'appli.
import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import * as db from './db';

const MAX_SIDE = 1600;

async function storeAsset(tripId: string, asset: ImagePicker.ImagePickerAsset) {
  const ctx = ImageManipulator.manipulate(asset.uri);
  const w = asset.width ?? 0;
  const h = asset.height ?? 0;
  if (w > MAX_SIDE || h > MAX_SIDE) ctx.resize(w >= h ? { width: MAX_SIDE } : { height: MAX_SIDE });
  const img = await ctx.renderAsync();
  const saved = await img.saveAsync({ compress: 0.7, format: SaveFormat.JPEG });
  const dir = new Directory(Paths.document, 'photos');
  if (!dir.exists) dir.create();
  const id = db.uuid();
  const dest = new File(dir, `${id}.jpg`);
  await new File(saved.uri).copy(dest);
  db.addPhoto(tripId, id, dest.uri);
}

/** Ajoute des photos à une sortie. Renvoie le nombre ajouté. */
export async function addPhotos(tripId: string, source: 'camera' | 'library'): Promise<number> {
  const perm =
    source === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    Alert.alert('Autorisation refusée', source === 'camera' ? "L'appli n'a pas accès à l'appareil photo." : "L'appli n'a pas accès aux photos.");
    return 0;
  }
  const res =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 10, quality: 1 });
  if (res.canceled) return 0;
  let n = 0;
  for (const a of res.assets) {
    try {
      await storeAsset(tripId, a);
      n++;
    } catch (e) {
      Alert.alert('Photo', `Impossible d'ajouter une photo : ${String(e)}`);
    }
  }
  return n;
}
