const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const basicAuth = require('express-basic-auth');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use('/admin', basicAuth({
    users: { 'admin': 'password123' },
    challenge: true,
}));

let adminSocket = null;
const clients = {};

app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));
app.get('/', (req, res) => res.send('Professional Server with Heartbeat is running.'));

wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
    const userAgent = req.headers['user-agent'];
    
    if (req.url === '/admin-ws') {
        adminSocket = ws;
        console.log('[+] Admin Panel connected.');
        
        ws.on('message', (message) => {
            try {
                const data = JSON.parse(message.toString());
                if (data.type === 'admin_heartbeat') return; // Ignore admin heartbeat

                const targetClient = clients[data.targetId];
                if (targetClient) {
                    targetClient.socket.send(JSON.stringify(data));
                }
            } catch (e) { console.error('Error parsing admin message:', e); }
        });

        ws.on('close', () => { adminSocket = null; console.log('[-] Admin Panel disconnected.'); });
        
        Object.keys(clients).forEach(deviceId => {
            if (clients[deviceId]) {
                notifyAdmin({ type: 'client_connected', id: deviceId, info: clients[deviceId].info, permissions: clients[deviceId].permissions });
            }
        });

    } else {
        // This is for clients
        ws.on('message', (message) => {
            try {
                const data = JSON.parse(message.toString());
                
                if (data.type === 'register_client' && data.deviceId) {
                    const deviceId = data.deviceId;
                    ws.deviceId = deviceId;
                    clients[deviceId] = { 
                        socket: ws, 
                        info: { ip: ip, userAgent: userAgent },
                        permissions: data.permissions || {}
                    };
                    console.log(`[+] Client registered: ID=${deviceId}, IP=${ip}`);
                    notifyAdmin({ type: 'client_connected', id: deviceId, info: clients[deviceId].info, permissions: clients[deviceId].permissions });
                
                } else if (data.type === 'heartbeat') {
                    // Do nothing
                } else if (data.type === 'manual_disconnect') {
                     if (ws.deviceId && clients[ws.deviceId]) {
                        console.log(`[!] Client sent disconnect signal: ID=${ws.deviceId}`);
                        delete clients[ws.deviceId];
                        notifyAdmin({ type: 'client_disconnected', id: ws.deviceId });
                        ws.terminate();
                    }
                // --- YEH HAI NAYA STREAMING LOGIC ---
                } else if (data.type === 'camera_stream') {
                    const messageForAdmin = { ...data, clientId: ws.deviceId };
                    notifyAdmin(messageForAdmin);
                } else {
                     if (data.permissions && ws.deviceId && clients[ws.deviceId]) {
                        clients[ws.deviceId].permissions = data.permissions;
                    }
                    const messageForAdmin = { ...data, clientId: ws.deviceId };
                    notifyAdmin(messageForAdmin);
                }
            } catch (e) { /* Ignore parsing errors for potentially large stream data */ }
        });
        
        ws.on('close', () => {
            if (ws.deviceId && clients[ws.deviceId]) {
                console.log(`[-] Client disconnected (connection closed): ID=${ws.deviceId}`);
                delete clients[ws.deviceId];
                notifyAdmin({ type: 'client_disconnected', id: ws.deviceId });
            }
        });
    }
});

const interval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
        if (ws.deviceId && clients[ws.deviceId]) {
            console.log(`[!] Heartbeat failed for ${ws.deviceId}. Terminating.`);
            delete clients[ws.deviceId];
            notifyAdmin({ type: 'client_disconnected', id: ws.deviceId });
        }
        return ws.terminate();
    }
    ws.isAlive = false;
    ws.ping(() => {});
  });
}, 15000);

wss.on('close', () => {
  clearInterval(interval);
});

function notifyAdmin(message) {
    if (adminSocket && adminSocket.readyState === WebSocket.OPEN) {
        adminSocket.send(JSON.stringify(message));
    }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`[*] Server is live on port ${PORT}`));
