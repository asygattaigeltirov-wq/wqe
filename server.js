const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

let sharedPosts = [];
let sharedTracks = [];
let sharedVideos = [];
let sharedGroups = [];
let sharedStories = [];
let privateMessages = [];
const ADMIN_NAME = 'qwe';
const bannedUsers = new Set();
const mutedUsers = new Set();
const supportMessages = [];
let currentPlayback = {
    trackId: null,
    isPlaying: false,
    currentTime: 0,
    startedBy: ''
};

const REACTIONS = ['👍', '🔥', '😂', '❤️'];
const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const filePath = req.url === '/' ? path.join(__dirname, 'index.html') : null;

    if (!filePath) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
    }

    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404);
            res.end('File not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(data);
    });
});

// Увеличен лимит до 100 МБ, чтобы проходили аудиофайлы в Base64
const wss = new WebSocket.Server({ server, maxPayload: 100 * 1024 * 1024 });

function getOnlineCount() {
    let count = 0;
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) count += 1;
    });
    return count;
}

function getOnlineProfiles() {
    const profiles = new Map();
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN && client.profile) {
            profiles.set(client.profile.name, {
                ...client.profile,
                isAdmin: client.profile.name === ADMIN_NAME,
                isMuted: mutedUsers.has(client.profile.name),
                isBanned: bannedUsers.has(client.profile.name)
            });
        }
    });
    return Array.from(profiles.values());
}

function syncModeration() {
    broadcast({
        type: 'sync_moderation',
        banned: Array.from(bannedUsers),
        muted: Array.from(mutedUsers)
    });
}

function getSupportAnswer(text) {
    const value = text.toLowerCase();
    if (/перезапуск|перезапуст|обнови.*страниц|ctrl.*f5/.test(value)) {
        return 'Чтобы перезапустить сайт: остановите сервер кнопкой в терминале или через Ctrl+C, затем выполните `node server.js` и откройте http://localhost:3000.';
    }
    if (/не.*вход|войти|имя/.test(value)) {
        return 'Введите имя на странице входа и нажмите «Войти в Волну». Если вас заблокировали администратором, доступ восстановит администратор.';
    }
    if (/видео|загруз.*видео/.test(value)) {
        return 'Откройте вкладку «Видео», нажмите «Выбрать видео» и загрузите файл размером до 30 МБ.';
    }
    if (/аватар|фото профил/.test(value)) {
        return 'Откройте свой профиль и нажмите карандаш рядом с аватаркой, затем выберите изображение.';
    }
    if (/мут|не могу.*сообщ|чат/.test(value)) {
        return 'Если не отправляются сообщения в чат, проверьте статус модерации в профиле. Администратор должен снять мут.';
    }
    if (/бан|заблокирован/.test(value)) {
        return 'При бане доступ к сайту закрыт. Разблокировку может выполнить администратор в панели «Админ».';
    }
    return null;
}

function closeBannedClient(name) {
    wss.clients.forEach((client) => {
        if (client.profile?.name === name) {
            client.send(JSON.stringify({ type: 'account_banned' }));
            client.close();
        }
    });
}

function broadcast(payload) {
    const raw = JSON.stringify(payload);
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(raw);
        }
    });
}

function broadcastOthers(senderWs, payload) {
    const raw = JSON.stringify(payload);
    wss.clients.forEach((client) => {
        if (client !== senderWs && client.readyState === WebSocket.OPEN) {
            client.send(raw);
        }
    });
}

wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'sync_posts', posts: sharedPosts }));
    ws.send(JSON.stringify({ type: 'sync_groups', groups: sharedGroups }));
    ws.send(JSON.stringify({ type: 'sync_tracks', tracks: sharedTracks }));
    ws.send(JSON.stringify({ type: 'sync_videos', videos: sharedVideos }));
    ws.send(JSON.stringify({ type: 'sync_stories', stories: sharedStories }));
    ws.send(JSON.stringify({ type: 'sync_playback', playback: currentPlayback }));
    ws.send(JSON.stringify({ type: 'sync_profiles', profiles: getOnlineProfiles() }));
    ws.send(JSON.stringify({ type: 'sync_moderation', banned: Array.from(bannedUsers), muted: Array.from(mutedUsers) }));
    ws.send(JSON.stringify({ type: 'sync_support', messages: [] }));
    broadcast({ type: 'online_count', count: getOnlineCount() });

    ws.on('message', (rawMessage) => {
        try {
            const data = JSON.parse(rawMessage.toString());
            if (data.type === 'identify' && data.profile && typeof data.profile.name === 'string') {
                const name = data.profile.name.trim().slice(0, 40);
                if (bannedUsers.has(name)) {
                    ws.send(JSON.stringify({ type: 'account_banned' }));
                    ws.close();
                    return;
                }
                ws.profile = {
                    name,
                    status: typeof data.profile.status === 'string' ? data.profile.status.slice(0, 100) : '',
                    avatar: typeof data.profile.avatar === 'string' ? data.profile.avatar : ''
                };
                if (ws.profile.name) broadcast({ type: 'sync_profiles', profiles: getOnlineProfiles() });
                ws.send(JSON.stringify({
                    type: 'sync_private',
                    messages: privateMessages.filter((message) =>
                        message.from === ws.profile.name || message.to === ws.profile.name
                    )
                }));
                ws.send(JSON.stringify({
                    type: 'sync_support',
                    messages: ws.profile.name === ADMIN_NAME
                        ? supportMessages
                        : supportMessages.filter((message) => message.author === ws.profile.name)
                }));
            } else if (data.type === 'moderate_user' && ws.profile?.name === ADMIN_NAME) {
                const name = typeof data.name === 'string' ? data.name.trim().slice(0, 40) : '';
                if (!name || name === ADMIN_NAME) return;
                if (data.action === 'ban') {
                    bannedUsers.add(name);
                    closeBannedClient(name);
                } else if (data.action === 'unban') {
                    bannedUsers.delete(name);
                } else if (data.action === 'mute') {
                    mutedUsers.add(name);
                } else if (data.action === 'unmute') {
                    mutedUsers.delete(name);
                }
                syncModeration();
                broadcast({ type: 'sync_profiles', profiles: getOnlineProfiles() });
            } else if (data.type === 'update_profile' && ws.profile && data.profile) {
                ws.profile.status = typeof data.profile.status === 'string' ? data.profile.status.slice(0, 100) : ws.profile.status;
                ws.profile.avatar = typeof data.profile.avatar === 'string' ? data.profile.avatar : ws.profile.avatar;
                sharedPosts.forEach((post) => {
                    if (post.author === ws.profile.name) post.avatar = ws.profile.avatar;
                });
                sharedVideos.forEach((video) => {
                    if (video.author === ws.profile.name) video.avatar = ws.profile.avatar;
                });
                sharedStories.forEach((story) => {
                    if (story.author === ws.profile.name) story.avatar = ws.profile.avatar;
                });
                broadcast({ type: 'sync_profiles', profiles: getOnlineProfiles() });
                broadcast({ type: 'sync_posts', posts: sharedPosts });
                broadcast({ type: 'sync_videos', videos: sharedVideos });
                broadcast({ type: 'sync_stories', stories: sharedStories });
            } else if (data.type === 'new_story' && ws.profile && data.story) {
                const now = Date.now();
                const image = typeof data.story.image === 'string' ? data.story.image : '';
                if (!image) return;
                sharedStories = sharedStories.filter((story) => now - story.createdAt < 24 * 60 * 60 * 1000);
                sharedStories.unshift({
                    id: typeof data.story.id === 'string' ? data.story.id : 's' + now,
                    author: ws.profile.name,
                    avatar: ws.profile.avatar,
                    image,
                    time: typeof data.story.time === 'string' ? data.story.time : '',
                    createdAt: now
                });
                broadcast({ type: 'sync_stories', stories: sharedStories });
            } else if (data.type === 'new_post' && data.post) {
                const post = {
                    ...data.post,
                    likes: 0,
                    reactions: { '👍': 0, '🔥': 0, '😂': 0, '❤️': 0 },
                    comments: []
                };
                sharedPosts.unshift(post);
                broadcast({ type: 'sync_posts', posts: sharedPosts });
            } else if (data.type === 'create_group' && ws.profile && data.group) {
                const name = typeof data.group.name === 'string' ? data.group.name.trim().slice(0, 60) : '';
                const description = typeof data.group.description === 'string' ? data.group.description.trim().slice(0, 300) : '';
                if (!name || sharedGroups.some((group) => group.name.toLowerCase() === name.toLowerCase())) {
                    ws.send(JSON.stringify({ type: 'group_error', message: name ? 'Сообщество с таким названием уже существует' : 'Введите название сообщества' }));
                    return;
                }
                sharedGroups.unshift({
                    id: 'g' + Date.now() + Math.random().toString(36).slice(2, 7),
                    name,
                    description,
                    owner: ws.profile.name,
                    members: [ws.profile.name],
                    posts: [],
                    createdAt: new Date().toISOString()
                });
                broadcast({ type: 'sync_groups', groups: sharedGroups });
            } else if (data.type === 'join_group' && ws.profile) {
                const group = sharedGroups.find((item) => item.id === data.groupId);
                if (group && !group.members.includes(ws.profile.name)) {
                    group.members.push(ws.profile.name);
                    broadcast({ type: 'sync_groups', groups: sharedGroups });
                }
            } else if (data.type === 'leave_group' && ws.profile) {
                const group = sharedGroups.find((item) => item.id === data.groupId);
                if (group) {
                    group.members = group.members.filter((name) => name !== ws.profile.name);
                    broadcast({ type: 'sync_groups', groups: sharedGroups });
                }
            } else if (data.type === 'new_group_post' && ws.profile && data.post) {
                const group = sharedGroups.find((item) => item.id === data.groupId);
                if (group && group.members.includes(ws.profile.name)) {
                    group.posts.unshift({
                        id: 'gp' + Date.now() + Math.random().toString(36).slice(2, 7),
                        author: ws.profile.name,
                        status: ws.profile.status,
                        avatar: ws.profile.avatar,
                        text: typeof data.post.text === 'string' ? data.post.text.trim().slice(0, 5000) : '',
                        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    });
                    broadcast({ type: 'sync_groups', groups: sharedGroups });
                }
            } else if (data.type === 'like_post') {
                const post = sharedPosts.find((p) => p.id === data.postId);
                if (post) {
                    post.likes = (post.likes || 0) + 1;
                    broadcast({ type: 'sync_posts', posts: sharedPosts });
                }
            } else if (data.type === 'react_post') {
                const post = sharedPosts.find((p) => p.id === data.postId);
                if (post && REACTIONS.includes(data.emoji)) {
                    post.reactions = post.reactions || { '👍': 0, '🔥': 0, '😂': 0, '❤️': 0 };
                    post.reactions[data.emoji] = (post.reactions[data.emoji] || 0) + 1;
                    broadcast({ type: 'sync_posts', posts: sharedPosts });
                }
            } else if (data.type === 'add_comment' && data.comment) {
                const post = sharedPosts.find((p) => p.id === data.postId);
                if (post) {
                    post.comments = post.comments || [];
                    post.comments.push(data.comment);
                    broadcast({ type: 'sync_posts', posts: sharedPosts });
                }
            } else if (data.type === 'new_track' && data.track) {
                const track = {
                    ...data.track,
                    likes: 0
                };
                sharedTracks.unshift(track);
                broadcast({ type: 'sync_tracks', tracks: sharedTracks });
            } else if (data.type === 'like_track') {
                const track = sharedTracks.find((t) => t.id === data.trackId);
                if (track) {
                    track.likes = (track.likes || 0) + 1;
                    broadcast({ type: 'sync_tracks', tracks: sharedTracks });
                }
            } else if (data.type === 'new_video' && data.video) {
                const video = {
                    ...data.video,
                    likes: 0
                };
                sharedVideos.unshift(video);
                broadcast({ type: 'sync_videos', videos: sharedVideos });
            } else if (data.type === 'like_video') {
                const video = sharedVideos.find((v) => v.id === data.videoId);
                if (video) {
                    video.likes = (video.likes || 0) + 1;
                    broadcast({ type: 'sync_videos', videos: sharedVideos });
                }
            } else if (data.type === 'playback_update' && data.playback) {
                currentPlayback = {
                    trackId: data.playback.trackId,
                    isPlaying: Boolean(data.playback.isPlaying),
                    currentTime: Number(data.playback.currentTime) || 0,
                    startedBy: data.playback.startedBy || ''
                };
                broadcastOthers(ws, { type: 'sync_playback', playback: currentPlayback });
            } else if (data.type === 'typing') {
                if (ws.profile && mutedUsers.has(ws.profile.name)) return;
                if (data.area === 'private' && typeof data.recipient === 'string') {
                    wss.clients.forEach((client) => {
                        if (client.readyState === WebSocket.OPEN &&
                            client.profile?.name === data.recipient) {
                            client.send(JSON.stringify({
                                type: 'typing',
                                name: data.name,
                                area: 'private',
                                sender: ws.profile?.name,
                                isTyping: Boolean(data.isTyping)
                            }));
                        }
                    });
                } else {
                    broadcastOthers(ws, {
                        type: 'typing',
                        name: data.name,
                        area: data.area,
                        isTyping: Boolean(data.isTyping)
                    });
                }
            } else if (data.type === 'private_chat' && ws.profile && typeof data.text === 'string') {
                if (mutedUsers.has(ws.profile.name)) {
                    ws.send(JSON.stringify({ type: 'muted' }));
                    return;
                }
                const recipient = typeof data.to === 'string' ? data.to.trim().slice(0, 40) : '';
                const text = data.text.trim().slice(0, 5000);
                if (!recipient || !text || recipient === ws.profile.name) return;
                const message = {
                    id: 'dm' + Date.now() + Math.random().toString(36).slice(2, 7),
                    from: ws.profile.name,
                    to: recipient,
                    text,
                    avatar: ws.profile.avatar,
                    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                };
                privateMessages.push(message);
                if (privateMessages.length > 2000) privateMessages.shift();
                wss.clients.forEach((client) => {
                    if (client.readyState === WebSocket.OPEN &&
                        client.profile &&
                        (client.profile.name === message.from || client.profile.name === message.to)) {
                        client.send(JSON.stringify({ type: 'private_chat', message }));
                    }
                });
            } else if (data.type === 'chat') {
                if (ws.profile && mutedUsers.has(ws.profile.name)) {
                    ws.send(JSON.stringify({ type: 'muted' }));
                    return;
                }
                broadcastOthers(ws, {
                    ...data,
                    avatar: data.avatar || ''
                });
            } else if (data.type === 'support_message' && ws.profile && typeof data.text === 'string') {
                const text = data.text.trim().slice(0, 1000);
                if (!text) return;
                const message = {
                    id: 's' + Date.now(),
                    author: ws.profile.name,
                    text,
                    fromAdmin: ws.profile.name === ADMIN_NAME,
                    target: typeof data.target === 'string' ? data.target : '',
                    time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                };
                supportMessages.push(message);
                if (ws.profile.name !== ADMIN_NAME) {
                    const answer = getSupportAnswer(text);
                    if (answer) {
                        supportMessages.push({
                            id: 'sbot' + Date.now(),
                            author: ADMIN_NAME,
                            text: answer,
                            fromAdmin: true,
                            target: ws.profile.name,
                            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                        });
                    }
                }
                wss.clients.forEach((client) => {
                    if (client.readyState !== WebSocket.OPEN || !client.profile) return;
                    if (client.profile.name === ADMIN_NAME ||
                        client.profile.name === message.author ||
                        client.profile.name === message.target) {
                        const visible = client.profile.name === ADMIN_NAME
                            ? supportMessages
                            : supportMessages.filter((item) => item.author === client.profile.name || item.target === client.profile.name);
                        client.send(JSON.stringify({ type: 'sync_support', messages: visible }));
                    }
                });
            }
        } catch (err) {
            console.error('Ошибка обработки сообщения:', err);
        }
    });

    ws.on('close', () => {
        broadcast({ type: 'sync_profiles', profiles: getOnlineProfiles() });
        broadcast({ type: 'online_count', count: getOnlineCount() });
    });
});

server.listen(3000, '0.0.0.0', () => {
    console.log('Сервер «Волна» запущен: http://localhost:3000');
});