import { io } from 'socket.io-client';

const BASE = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001';

export const socket = io(BASE, {
  query: { type: 'dashboard' },
  withCredentials: true,
  autoConnect: false,
  reconnectionAttempts: 50,
  reconnectionDelay: 2000,
});

export default socket;
