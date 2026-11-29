import { MayaVRMScene } from './vrm_scene.js';
import { MayaVisionController } from './vision.js';

document.addEventListener('DOMContentLoaded', () => {
    // --- DOM Elements ---
    const vrmContainer = document.getElementById('vrm-container');
    const loadingOverlay = document.getElementById('loading-overlay');
    const loadingBarFill = document.getElementById('loading-bar-fill');
    const loadingProgressText = document.getElementById('loading-progress-text');

    const chatSidebar = document.getElementById('chat-sidebar');
    const chatMessages = document.getElementById('chat-messages');
    const chatForm = document.getElementById('chat-form');
    const chatInput = document.getElementById('chat-input');
    const sendBtn = document.getElementById('send-btn');
    const micBtn = document.getElementById('mic-btn');
    const muteBtn = document.getElementById('mute-btn');
    const clearBtn = document.getElementById('clear-btn');
    const resetCamBtn = document.getElementById('reset-cam-btn');
    const camBtn = document.getElementById('cam-btn');
    const visionPip = document.getElementById('vision-pip');
    const visionVideo = document.getElementById('vision-video');
    const visionBadge = document.getElementById('vision-badge');
    const toggleChatBtn = document.getElementById('toggle-chat-btn');

    const statusBadge = document.getElementById('status-badge');
    const emotionBadge = document.getElementById('emotion-badge');
    const subtitlesContainer = document.getElementById('subtitles-container');
    const subtitlesText = document.getElementById('subtitles-text');

    const diagToggle = document.getElementById('diag-toggle');
    const diagPanel = document.getElementById('diag-panel');
    const diagEmotionInt = document.getElementById('diag-emotion-int');
    const diagState = document.getElementById('diag-state');
    const diagLatency = document.getElementById('diag-latency');
    const diagLastTool = document.getElementById('diag-last-tool');
    const diagTokens = document.getElementById('diag-tokens');

    // --- State ---
    let messages = [];
    let isStreaming = false;
    let isMuted = false;

    // --- 1. Initialize 3D VRM Scene ---
    const maya3d = new MayaVRMScene(vrmContainer, {
        onProgress: (pct) => {
            if (loadingBarFill) loadingBarFill.style.width = `${pct}%`;
            if (loadingProgressText) loadingProgressText.textContent = `Loading 3D Maya (${pct}%)...`;
        },
        onReady: () => {
            if (loadingBarFill) loadingBarFill.style.width = '100%';
            if (loadingProgressText) loadingProgressText.textContent = 'Maya 3D ready!';
            setTimeout(() => {
                loadingOverlay?.classList.add('hidden');
            }, 350);
        },
        onError: (err) => {
            if (loadingProgressText) {
                loadingProgressText.textContent = `Failed to load 3D model: ${err?.message || 'Unknown error'}`;
            }
        }
    });

    // --- 2. UI Helpers ---
    function setStatus(state) {
        const label = state.toUpperCase();
        if (statusBadge) statusBadge.textContent = label;
        if (diagState) diagState.textContent = state.charAt(0).toUpperCase() + state.slice(1);
        maya3d.setState(state.toLowerCase());
    }

    function setEmotionUI(emotion, score = 5) {
        const e = (emotion || 'neutral').toLowerCase();
        const emojiMap = {
            happy: '😊',
            sad: '🥺',
            angry: '😠',
            surprised: '😲',
            relaxed: '😌',
            neutral: '😊'
        };
        const emoji = emojiMap[e] || '😊';
        if (emotionBadge) emotionBadge.textContent = `${emoji} ${e.toUpperCase()}`;
        const normIntensity = Math.min(1, Math.max(0.2, score / 10));
        if (diagEmotionInt) diagEmotionInt.textContent = normIntensity.toFixed(2);
        maya3d.setEmotion(e, normIntensity);
    }

    function appendMessage(role, text) {
        const div = document.createElement('div');
        div.className = `message-bubble ${role === 'user' ? 'user-message' : 'maya-message'}`;
        div.textContent = text;
        chatMessages.appendChild(div);
        chatMessages.scrollTop = chatMessages.scrollHeight;
        return div;
    }

    function appendActionPill(text) {
        const div = document.createElement('div');
        div.className = 'system-action-pill';
        div.textContent = text;
        chatMessages.appendChild(div);
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }

    function showSubtitle(text) {
        if (!subtitlesContainer || !subtitlesText) return;
        subtitlesText.textContent = text;
        subtitlesContainer.style.display = text ? 'block' : 'none';
    }

    // --- 3. Speech Synthesis (TTS) + Lip-Sync ---
    function speakText(text) {
        if (isMuted || !text || !('speechSynthesis' in window)) {
            maya3d.setSpeaking(false);
            setStatus('idle');
            return;
        }

        window.speechSynthesis.cancel();
        const cleanText = text.replace(/\[ACTION:.*?\]/g, '').trim();
        if (!cleanText) {
            setStatus('idle');
            return;
        }

        const utterance = new SpeechSynthesisUtterance(cleanText);
        const voices = window.speechSynthesis.getVoices();
        const hasDevanagari = /[\u0900-\u097F]/.test(cleanText);
        const preferredVoice = voices.find((v) =>
            hasDevanagari ? v.lang.startsWith('hi') : v.lang.startsWith('en') && /female|zira|aria|google/i.test(v.name)
        ) || voices.find((v) => (hasDevanagari ? v.lang.startsWith('hi') : v.lang.startsWith('en')));

        if (preferredVoice) utterance.voice = preferredVoice;
        utterance.lang = hasDevanagari ? 'hi-IN' : 'en-US';
        utterance.pitch = 1.12;
        utterance.rate = 1.02;

        utterance.onstart = () => {
            setStatus('speaking');
            maya3d.setSpeaking(true);
            showSubtitle(cleanText);
        };
        utterance.onend = () => {
            maya3d.setSpeaking(false);
            setStatus('idle');
            setTimeout(() => showSubtitle(''), 1500);
        };
        utterance.onerror = () => {
            maya3d.setSpeaking(false);
            setStatus('idle');
            showSubtitle('');
        };

        window.speechSynthesis.speak(utterance);
    }

    // --- 4. Chat & SSE Streaming ---
    async function sendMessage(userText) {
        if (!userText.trim() || isStreaming) return;
        isStreaming = true;

        appendMessage('user', userText);
        messages.push({ role: 'user', content: userText });

        chatInput.value = '';
        chatInput.style.height = 'auto';
        sendBtn.style.display = 'none';
        micBtn.style.display = 'inline-flex';

        setStatus('thinking');
        const mayaBubble = appendMessage('maya', '...');
        let fullReply = '';
        let tokenCount = 0;
        const startTime = performance.now();

        try {
            const response = await fetch('/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ messages, user_id: 'default_user' })
            });

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(errData.error || `HTTP ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const parts = buffer.split('\n\n');
                buffer = parts.pop() || '';

                for (const part of parts) {
                    const lines = part.split('\n');
                    let eventType = 'message';
                    let dataLine = '';

                    for (const line of lines) {
                        if (line.startsWith('event:')) eventType = line.slice(6).trim();
                        else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
                    }

                    if (!dataLine) continue;
                    const payload = JSON.parse(dataLine);

                    if (eventType === 'token' && payload.token) {
                        if (fullReply === '') maya3d.setSpeaking(true);
                        fullReply += payload.token;
                        tokenCount++;
                        mayaBubble.textContent = fullReply.replace(/\[ACTION:.*?\]/g, '').trim() || '...';
                        chatMessages.scrollTop = chatMessages.scrollHeight;
                        if (diagTokens) diagTokens.textContent = String(tokenCount);
                    } else if (eventType === 'actions' && Array.isArray(payload)) {
                        for (const act of payload) {
                            if (diagLastTool) diagLastTool.textContent = act.action || '-';
                            appendActionPill(`⚡ ${act.action}: ${act.message || 'Done'}`);
                            if (act.url) window.open(act.url, '_blank', 'noopener');
                        }
                    } else if (eventType === 'metadata') {
                        setEmotionUI(payload.sentiment, payload.score);
                        const s = (payload.sentiment || '').toLowerCase();
                        if (s === 'happy' || s === 'excited') {
                            maya3d.triggerAction(payload.score >= 8 ? 'cheer' : 'nod', 2200);
                        }
                    } else if (eventType === 'error') {
                        mayaBubble.textContent = payload.error || 'Something went wrong.';
                    }
                }
            }

            const elapsed = Math.round(performance.now() - startTime);
            if (diagLatency) diagLatency.textContent = `${elapsed}ms`;

            const cleanedReply = fullReply.replace(/\[ACTION:.*?\]/g, '').trim();
            if (cleanedReply) {
                mayaBubble.textContent = cleanedReply;
                messages.push({ role: 'assistant', content: cleanedReply });
                speakText(cleanedReply);
            } else {
                maya3d.setSpeaking(false);
                setStatus('idle');
            }
        } catch (err) {
            console.error(err);
            mayaBubble.textContent = `⚠️ ${err.message}`;
            maya3d.setSpeaking(false);
            setStatus('idle');
        } finally {
            isStreaming = false;
        }
    }

    // --- 5. Event Listeners ---
    chatInput.addEventListener('input', () => {
        chatInput.style.height = 'auto';
        chatInput.style.height = `${Math.min(chatInput.scrollHeight, 110)}px`;
        const hasText = chatInput.value.trim().length > 0;
        sendBtn.style.display = hasText ? 'inline-flex' : 'none';
        micBtn.style.display = hasText ? 'none' : 'inline-flex';
    });

    chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage(chatInput.value);
        }
    });

    chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        sendMessage(chatInput.value);
    });

    resetCamBtn?.addEventListener('click', () => maya3d.resetCamera());

    // --- Live Webcam Vision (Face + Hand Gestures) ---
    const gestureActionMap = {
        Open_Palm: { action: 'wave', emotion: 'happy', label: '👋 Wave' },
        Victory: { action: 'cheer', emotion: 'happy', label: '✌️ Cheer' },
        Thumb_Up: { action: 'nod', emotion: 'happy', label: '👍 Nod' },
        ILoveYou: { action: 'shy', emotion: 'relaxed', label: '🤟 Shy' },
        Pointing_Up: { action: 'think', emotion: 'neutral', label: '☝️ Think' }
    };

    const vision = new MayaVisionController({
        onFaceMove: (x, y) => {
            maya3d.setExternalLookAt(x, y);
        },
        onUserExpression: (emotion, intensity) => {
            if (!isStreaming && !maya3d.activeAction) {
                setEmotionUI(emotion, Math.round(intensity * 10));
            }
        },
        onGesture: (gestureName) => {
            const mapped = gestureActionMap[gestureName];
            if (mapped) {
                if (visionBadge) visionBadge.textContent = mapped.label;
                maya3d.triggerAction(mapped.action, 2500);
                setEmotionUI(mapped.emotion, 8);
            } else if (visionBadge) {
                visionBadge.textContent = `✋ ${gestureName}`;
            }
        },
        onStatus: (msg) => {
            if (visionBadge) visionBadge.textContent = msg;
        },
        onError: (err) => {
            console.error('Vision error:', err);
            camBtn?.classList.remove('active');
            if (visionPip) visionPip.style.display = 'none';
            maya3d.setExternalLookAt(null, null);
            appendActionPill(`📷 Camera unavailable: ${err.message}`);
        }
    });

    camBtn?.addEventListener('click', async () => {
        if (vision.active) {
            vision.stop();
            camBtn.classList.remove('active');
            if (visionPip) visionPip.style.display = 'none';
            maya3d.setExternalLookAt(null, null);
        } else {
            camBtn.classList.add('active');
            if (visionPip) visionPip.style.display = 'block';
            await vision.start(visionVideo);
        }
    });

    document.querySelectorAll('.action-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            const action = btn.getAttribute('data-action');
            maya3d.triggerAction(action, 2600);
        });
    });

    muteBtn?.addEventListener('click', () => {
        isMuted = !isMuted;
        muteBtn.classList.toggle('active', isMuted);
        muteBtn.innerHTML = isMuted
            ? '<i class="fa-solid fa-volume-xmark"></i>'
            : '<i class="fa-solid fa-volume-high"></i>';
        if (isMuted && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel();
            maya3d.setSpeaking(false);
            setStatus('idle');
        }
    });

    clearBtn?.addEventListener('click', () => {
        messages = [];
        chatMessages.innerHTML = '<div class="message-bubble maya-message">Hello! मैं Maya हूँ।</div>';
        setEmotionUI('neutral', 5);
        setStatus('idle');
    });

    toggleChatBtn?.addEventListener('click', () => {
        chatSidebar?.classList.toggle('collapsed');
    });

    diagToggle?.addEventListener('click', () => {
        diagToggle.classList.toggle('active');
        diagPanel?.classList.toggle('open');
    });

    // Voice Input (Web Speech API)
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition && micBtn) {
        const recognition = new SpeechRecognition();
        recognition.lang = 'hi-IN';
        recognition.interimResults = false;

        micBtn.addEventListener('click', () => {
            if (micBtn.classList.contains('recording')) {
                recognition.stop();
                return;
            }
            setStatus('listening');
            micBtn.classList.add('recording');
            recognition.start();
        });

        recognition.onresult = (e) => {
            const transcript = e.results[0][0].transcript;
            micBtn.classList.remove('recording');
            sendMessage(transcript);
        };

        recognition.onerror = () => {
            micBtn.classList.remove('recording');
            setStatus('idle');
        };

        recognition.onend = () => {
            micBtn.classList.remove('recording');
            if (!isStreaming) setStatus('idle');
        };
    } else if (micBtn) {
        micBtn.title = 'Voice input not supported in this browser';
    }
});
