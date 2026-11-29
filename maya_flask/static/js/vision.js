// Real-time Webcam Face & Hand Gesture Tracking using MediaPipe Tasks Vision
// Inspired by gauranshahuja/jarvis hand & face interaction

const VISION_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';

export class MayaVisionController {
    constructor({ onFaceMove, onUserExpression, onGesture, onStatus, onError } = {}) {
        this.onFaceMove = onFaceMove || (() => {});
        this.onUserExpression = onUserExpression || (() => {});
        this.onGesture = onGesture || (() => {});
        this.onStatus = onStatus || (() => {});
        this.onError = onError || (() => {});

        this.active = false;
        this.stream = null;
        this.video = null;
        this.faceLandmarker = null;
        this.gestureRecognizer = null;
        this.rafId = null;
        this.lastVideoTime = -1;
        this.lastGestureTime = 0;
        this.lastGestureName = '';
    }

    async _initModels() {
        if (this.faceLandmarker && this.gestureRecognizer) return;

        this.onStatus('Loading AI vision...');
        const vision = await import(`${VISION_CDN}/vision_bundle.mjs`);
        const { FilesetResolver, FaceLandmarker, GestureRecognizer } = vision;

        const filesetResolver = await FilesetResolver.forVisionTasks(`${VISION_CDN}/wasm`);

        this.faceLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
                modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
                delegate: 'GPU'
            },
            outputFaceBlendshapes: true,
            runningMode: 'VIDEO',
            numFaces: 1
        });

        this.gestureRecognizer = await GestureRecognizer.createFromOptions(filesetResolver, {
            baseOptions: {
                modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
                delegate: 'GPU'
            },
            runningMode: 'VIDEO',
            numHands: 1
        });
    }

    async start(videoEl) {
        if (this.active) return;
        this.video = videoEl;

        try {
            await this._initModels();
            this.onStatus('Starting camera...');

            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
                audio: false
            });

            this.video.srcObject = this.stream;
            await this.video.play();

            this.active = true;
            this.onStatus('Live Vision Active');
            this._loop();
        } catch (err) {
            this.stop();
            this.onError(err);
        }
    }

    stop() {
        this.active = false;
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
        if (this.stream) {
            for (const track of this.stream.getTracks()) {
                track.stop();
            }
            this.stream = null;
        }
        if (this.video) {
            this.video.srcObject = null;
        }
        this.onStatus('Vision Off');
    }

    _loop() {
        if (!this.active || !this.video) return;

        const nowMs = performance.now();
        if (this.video.readyState >= 2 && this.video.currentTime !== this.lastVideoTime) {
            this.lastVideoTime = this.video.currentTime;

            // 1. Face tracking & expression mirroring
            if (this.faceLandmarker) {
                const faceResult = this.faceLandmarker.detectForVideo(this.video, nowMs);
                if (faceResult.faceLandmarks?.length > 0) {
                    const nose = faceResult.faceLandmarks[0][1];
                    // Mirror X so moving right in front of camera moves Maya's eyes right
                    const nx = (0.5 - nose.x) * 2.0;
                    const ny = (0.5 - nose.y) * 2.0;
                    this.onFaceMove(nx, ny);
                }

                if (faceResult.faceBlendshapes?.length > 0) {
                    const cats = faceResult.faceBlendshapes[0].categories;
                    const getScore = (name) => cats.find((c) => c.categoryName === name)?.score || 0;
                    const smile = (getScore('mouthSmileLeft') + getScore('mouthSmileRight')) * 0.5;
                    const browUp = getScore('browInnerUp');

                    if (smile > 0.48) {
                        this.onUserExpression('happy', Math.min(1, smile));
                    } else if (browUp > 0.55) {
                        this.onUserExpression('surprised', Math.min(1, browUp));
                    } else {
                        this.onUserExpression('neutral', 0.4);
                    }
                }
            }

            // 2. Hand gesture recognition
            if (this.gestureRecognizer) {
                const gestureResult = this.gestureRecognizer.recognizeForVideo(this.video, nowMs);
                const top = gestureResult.gestures?.[0]?.[0];
                if (top && top.score > 0.62 && top.categoryName !== 'None') {
                    const cooldownPassed = nowMs - this.lastGestureTime > 2400;
                    if (cooldownPassed || top.categoryName !== this.lastGestureName) {
                        if (cooldownPassed) {
                            this.lastGestureTime = nowMs;
                            this.lastGestureName = top.categoryName;
                            this.onGesture(top.categoryName, top.score);
                        }
                    }
                }
            }
        }

        this.rafId = requestAnimationFrame(() => this._loop());
    }
}
