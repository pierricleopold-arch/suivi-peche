// La tâche GPS doit être déclarée AVANT tout le reste (voir src/tracking.ts).
import './src/tracking';

import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
