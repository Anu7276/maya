import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

export class MayaVRMScene {
    constructor(container, { onProgress, onReady, onError } = {}) {
        this.container = container;
        this.onProgress = onProgress || (() => {});
        this.onReady = onReady || (() => {});
        this.onError = onError || (() => {});

        this.vrm = null;
        this.clock = new THREE.Clock();
        this.elapsedTime = 0;

        // Interactive state
        this.state = 'idle'; // 'idle' | 'listening' | 'thinking' | 'speaking'
        this.targetEmotion = 'neutral';
        this.emotionIntensity = 0.55;
        this.isSpeaking = false;
        this.keyboardOpen = false;

        // Active one-shot action ('wave' | 'shy' | 'cheer' | 'nod' | null)
        this.activeAction = null;
        this.actionTimer = 0;
        this.actionDuration = 0;
        this.baseHipsPos = new THREE.Vector3();

        // Blinking state
        this.blinkTimer = 0;
        this.nextBlinkDelay = 3.0;
        this.blinkProgress = 0;
        this.isBlinking = false;

        // Look-at target
        this.lookAtTarget = new THREE.Object3D();
        this.mouseNDC = new THREE.Vector2(0, 0);

        // Default camera framing (computed after VRM loads)
        this.defaultCamPos = new THREE.Vector3(0.35, 1.42, 1.75);
        this.defaultTarget = new THREE.Vector3(-0.18, 1.32, 0);

        this._initThree();
        this._initLights();
        this._initStarfield();
        this._bindEvents();
        this._loadVRM('/static/models/maya.vrm');
        this._animate();
    }

    _initThree() {
        const width = this.container.clientWidth || window.innerWidth;
        const height = this.container.clientHeight || window.innerHeight;

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x050714);
        this.scene.fog = new THREE.FogExp2(0x050714, 0.045);

        this.camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 100);
        this.camera.position.copy(this.defaultCamPos);

        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            alpha: false,
            powerPreference: 'high-performance'
        });
        this.renderer.setSize(width, height);
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.08;
        this.container.appendChild(this.renderer.domElement);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.07;
        this.controls.enablePan = true;
        this.controls.minDistance = 0.65;
        this.controls.maxDistance = 4.5;
        this.controls.maxPolarAngle = Math.PI * 0.62;
        this.controls.minPolarAngle = Math.PI * 0.15;
        this.controls.target.copy(this.defaultTarget);
        this.controls.update();

        this.scene.add(this.lookAtTarget);
    }

    _initLights() {
        const hemiLight = new THREE.HemisphereLight(0xc7d2fe, 0x1e1b4b, 1.1);
        this.scene.add(hemiLight);

        const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.45);
        keyLight.position.set(1.8, 2.6, 2.5);
        this.scene.add(keyLight);

        const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.4);
        rimLight.position.set(-2.2, 2.0, -2.0);
        this.scene.add(rimLight);

        const fillLight = new THREE.DirectionalLight(0xc084fc, 0.55);
        fillLight.position.set(-1.5, 1.2, 1.5);
        this.scene.add(fillLight);
    }

    _initStarfield() {
        const count = 450;
        const positions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            positions[i * 3] = (Math.random() - 0.5) * 24;
            positions[i * 3 + 1] = (Math.random() - 0.2) * 14;
            positions[i * 3 + 2] = -2 - Math.random() * 16;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const mat = new THREE.PointsMaterial({
            color: 0x93c5fd,
            size: 0.035,
            transparent: true,
            opacity: 0.65
        });
        this.stars = new THREE.Points(geo, mat);
        this.scene.add(this.stars);
    }

    _bindEvents() {
        window.addEventListener('resize', () => {
            const w = this.container.clientWidth || window.innerWidth;
            const h = this.container.clientHeight || window.innerHeight;
            this.camera.aspect = w / h;
            this.camera.updateProjectionMatrix();
            this.renderer.setSize(w, h);
            this._frameCameraToModel();
        });

        window.visualViewport?.addEventListener('resize', () => {
            this._frameCameraToModel();
        });

        window.addEventListener('pointermove', (e) => {
            this.mouseNDC.x = (e.clientX / window.innerWidth) * 2 - 1;
            this.mouseNDC.y = -(e.clientY / window.innerHeight) * 2 + 1;
        });
    }

    _loadVRM(url) {
        const loader = new GLTFLoader();
        loader.register((parser) => new VRMLoaderPlugin(parser));

        loader.load(
            url,
            (gltf) => {
                const vrm = gltf.userData.vrm;
                if (!vrm) {
                    this.onError(new Error('Loaded file does not contain VRM data.'));
                    return;
                }

                VRMUtils.removeUnnecessaryVertices?.(gltf.scene);
                VRMUtils.combineSkeletons?.(gltf.scene);
                VRMUtils.rotateVRM0?.(vrm);

                vrm.scene.traverse((obj) => {
                    obj.frustumCulled = false;
                });

                this.vrm = vrm;
                this.scene.add(vrm.scene);

                const hips = vrm.humanoid?.getNormalizedBoneNode('hips');
                if (hips) this.baseHipsPos.copy(hips.position);

                if (vrm.lookAt) {
                    vrm.lookAt.target = this.lookAtTarget;
                }

                this._applyRelaxedFingers();
                this._frameCameraToModel();
                this.onReady(vrm);

                // Greet user with a cute wave on load
                setTimeout(() => this.triggerAction('wave', 2600), 600);
            },
            (progress) => {
                if (progress.total > 0) {
                    const pct = Math.min(100, Math.round((progress.loaded / progress.total) * 100));
                    this.onProgress(pct);
                }
            },
            (err) => {
                console.error('Failed to load VRM:', err);
                this.onError(err);
            }
        );
    }

    _frameCameraToModel() {
        if (!this.vrm?.humanoid) return;

        this.vrm.scene.updateMatrixWorld(true);
        const head = this.vrm.humanoid.getNormalizedBoneNode('head');
        const chest = this.vrm.humanoid.getNormalizedBoneNode('chest') ||
                      this.vrm.humanoid.getNormalizedBoneNode('spine');

        const headPos = new THREE.Vector3();
        const chestPos = new THREE.Vector3();

        if (head) head.getWorldPosition(headPos);
        else headPos.set(0, 1.45, 0);

        if (chest) chest.getWorldPosition(chestPos);
        else chestPos.set(0, 1.2, 0);

        const isMobile = window.matchMedia('(max-width: 768px)').matches;
        const w = this.container.clientWidth || window.innerWidth;
        const h = this.container.clientHeight || window.innerHeight;
        const aspect = w / h;

        if (isMobile) {
            const isKeyboard = this.keyboardOpen || h < 560 || (window.visualViewport && window.visualViewport.height < window.screen.height * 0.68);
            if (isKeyboard) {
                // Aim slightly above head so Maya's full head & hair sit lower, clear of the top bar
                const faceTargetY = headPos.y + 0.08;
                this.defaultTarget.set(0, faceTargetY, 0);
                this.defaultCamPos.set(0, faceTargetY + 0.04, 2.25);
            } else {
                const targetY = headPos.y - 0.56;
                const mobileDist = aspect < 0.65 ? 3.45 : 2.85;
                this.defaultTarget.set(0, targetY, 0);
                this.defaultCamPos.set(0, targetY + 0.12, mobileDist);
            }
        } else {
            const focusY = THREE.MathUtils.lerp(chestPos.y, headPos.y, 0.65);
            this.defaultTarget.set(-0.22, focusY, 0);
            this.defaultCamPos.set(-0.14, focusY + 0.06, 1.55);
        }
        this.resetCamera();
    }

    resetCamera() {
        this.camera.position.copy(this.defaultCamPos);
        this.controls.target.copy(this.defaultTarget);
        this.controls.update();
    }

    _applyRelaxedFingers() {
        if (!this.vrm?.humanoid) return;
        const get = (name) => this.vrm.humanoid.getNormalizedBoneNode(name);

        const leftFingers = [
            'leftIndexProximal', 'leftIndexIntermediate',
            'leftMiddleProximal', 'leftMiddleIntermediate',
            'leftRingProximal', 'leftRingIntermediate',
            'leftLittleProximal', 'leftLittleIntermediate'
        ];
        const rightFingers = [
            'rightIndexProximal', 'rightIndexIntermediate',
            'rightMiddleProximal', 'rightMiddleIntermediate',
            'rightRingProximal', 'rightRingIntermediate',
            'rightLittleProximal', 'rightLittleIntermediate'
        ];

        for (const name of leftFingers) {
            const b = get(name);
            if (b) b.rotation.z = -0.24;
        }
        for (const name of rightFingers) {
            const b = get(name);
            if (b) b.rotation.z = 0.24;
        }
    }

    setState(newState) {
        this.state = newState;
    }

    setKeyboardOpen(open) {
        this.keyboardOpen = Boolean(open);
        this._frameCameraToModel();
    }

    setEmotion(emotion, intensity = 0.65) {
        this.targetEmotion = (emotion || 'neutral').toLowerCase();
        this.emotionIntensity = Math.max(0.2, Math.min(1.0, intensity));
    }

    setSpeaking(speaking) {
        this.isSpeaking = Boolean(speaking);
        if (!this.isSpeaking && this.vrm?.expressionManager) {
            for (const viseme of ['aa', 'ih', 'ou', 'ee', 'oh']) {
                this.vrm.expressionManager.setValue(viseme, 0);
            }
        }
    }

    triggerAction(actionName, durationMs = 2600) {
        if (!actionName) return;
        this.activeAction = actionName.toLowerCase();
        this.actionTimer = 0;
        this.actionDuration = durationMs / 1000;
    }

    _lerpBone(boneName, targetRot, alpha = 0.1) {
        const bone = this.vrm?.humanoid?.getNormalizedBoneNode(boneName);
        if (!bone) return;
        bone.rotation.x = THREE.MathUtils.lerp(bone.rotation.x, targetRot.x ?? 0, alpha);
        bone.rotation.y = THREE.MathUtils.lerp(bone.rotation.y, targetRot.y ?? 0, alpha);
        bone.rotation.z = THREE.MathUtils.lerp(bone.rotation.z, targetRot.z ?? 0, alpha);
    }

    _updateBodyAndHands(t, delta) {
        if (!this.vrm?.humanoid) return;

        // Advance active one-shot action
        if (this.activeAction) {
            this.actionTimer += delta;
            if (this.actionTimer >= this.actionDuration) {
                this.activeAction = null;
            }
        }

        const breath = Math.sin(t * 1.7);
        const sway = Math.sin(t * 0.65);

        // Default relaxed feminine pose targets
        const pose = {
            hips: { x: 0, y: sway * 0.04, z: Math.cos(t * 0.5) * 0.015 },
            spine: { x: breath * 0.015, y: sway * 0.03, z: -sway * 0.015 },
            chest: { x: breath * 0.02, y: 0, z: 0 },
            neck: { x: 0, y: 0, z: 0 },
            head: {
                x: Math.sin(t * 0.9) * 0.025,
                y: Math.sin(t * 0.45) * 0.045,
                z: Math.sin(t * 0.7) * 0.035
            },
            leftUpperArm: { x: 0.08 + breath * 0.02, y: 0.05, z: -1.22 - breath * 0.025 },
            rightUpperArm: { x: 0.08 + breath * 0.02, y: -0.05, z: 1.22 + breath * 0.025 },
            leftLowerArm: { x: -0.1, y: 0.22, z: -0.08 },
            rightLowerArm: { x: -0.1, y: -0.22, z: 0.08 },
            leftHand: { x: 0, y: 0, z: -0.06 },
            rightHand: { x: 0, y: 0, z: 0.06 }
        };

        // Subtle hip weight shift
        const hips = this.vrm.humanoid.getNormalizedBoneNode('hips');
        if (hips) {
            const targetX = this.baseHipsPos.x + sway * 0.012;
            const targetY = this.baseHipsPos.y + Math.abs(breath) * 0.004;
            hips.position.x = THREE.MathUtils.lerp(hips.position.x, targetX, 0.08);
            hips.position.y = THREE.MathUtils.lerp(hips.position.y, targetY, 0.08);
        }

        // State-driven natural body & hand gestures
        if (this.activeAction === 'wave') {
            const w = Math.sin(this.actionTimer * 9.0);
            pose.rightUpperArm = { x: -0.15, y: 0, z: -0.32 };
            pose.rightLowerArm = { x: 0, y: 0, z: -1.45 + w * 0.25 };
            pose.rightHand = { x: -1.35, y: 0, z: w * 0.18 };
            pose.head = { x: -0.04, y: -0.06, z: 0.08 };
            pose.leftUpperArm = { x: 0.1, y: 0.08, z: -1.24 };
            pose.leftLowerArm = { x: -0.12, y: 0.3, z: -0.08 };
        } else if (this.activeAction === 'shy') {
            pose.leftUpperArm = { x: -0.35, y: 0.45, z: -0.95 };
            pose.rightUpperArm = { x: -0.35, y: -0.45, z: 0.95 };
            pose.leftLowerArm = { x: -0.15, y: 1.05, z: 0.15 };
            pose.rightLowerArm = { x: -0.15, y: -1.05, z: -0.15 };
            pose.head = { x: 0.08, y: 0.08, z: -0.12 };
            pose.spine.z = 0.04;
        } else if (this.activeAction === 'cheer') {
            const bounce = Math.abs(Math.sin(this.actionTimer * 7.5));
            pose.leftUpperArm = { x: -0.2, y: 0.1, z: 0.35 + bounce * 0.18 };
            pose.rightUpperArm = { x: -0.2, y: -0.1, z: -0.35 - bounce * 0.18 };
            pose.leftLowerArm = { x: 0, y: 0.25, z: 0.35 };
            pose.rightLowerArm = { x: 0, y: -0.25, z: -0.35 };
            pose.head = { x: -0.06, y: 0, z: Math.sin(this.actionTimer * 5.0) * 0.08 };
            if (hips) hips.position.y = this.baseHipsPos.y + bounce * 0.035;
        } else if (this.activeAction === 'nod') {
            pose.head = { x: Math.sin(this.actionTimer * 8.0) * 0.16, y: 0, z: 0.04 };
            pose.rightUpperArm = { x: -0.15, y: -0.15, z: 1.12 };
            pose.rightLowerArm = { x: -0.15, y: -0.65, z: -0.22 };
        } else if (this.activeAction === 'think') {
            pose.rightUpperArm = { x: -0.45, y: -0.2, z: 0.85 };
            pose.rightLowerArm = { x: -0.2, y: -1.25, z: -0.65 };
            pose.rightHand = { x: 0.15, y: 0, z: -0.1 };
            pose.head = { x: -0.06, y: 0.08, z: 0.12 };
            pose.spine.x = 0.03;
        } else if (this.state === 'thinking') {
            pose.rightUpperArm = { x: -0.45, y: -0.2, z: 0.85 };
            pose.rightLowerArm = { x: -0.2, y: -1.25, z: -0.65 };
            pose.rightHand = { x: 0.15, y: 0, z: -0.1 };
            pose.head = { x: -0.06, y: 0.08, z: 0.12 };
            pose.spine.x = 0.03;
        } else if (this.state === 'listening') {
            pose.spine.x = 0.04;
            pose.head = { x: 0.03, y: -0.05, z: -0.09 };
            pose.leftLowerArm = { x: -0.15, y: 0.45, z: 0.08 };
            pose.rightLowerArm = { x: -0.15, y: -0.45, z: -0.08 };
        } else if (this.state === 'speaking' || this.isSpeaking) {
            const g1 = Math.sin(t * 2.8);
            const g2 = Math.cos(t * 2.1);
            pose.leftUpperArm = { x: -0.15 + g1 * 0.08, y: 0.15, z: -1.1 + g2 * 0.08 };
            pose.rightUpperArm = { x: -0.22 - g1 * 0.1, y: -0.18, z: 1.05 - g2 * 0.09 };
            pose.leftLowerArm = { x: -0.22, y: 0.65 + g1 * 0.22, z: 0.18 };
            pose.rightLowerArm = { x: -0.25, y: -0.75 - g2 * 0.25, z: -0.22 };
            pose.leftHand = { x: g1 * 0.12, y: 0, z: 0.08 };
            pose.rightHand = { x: g2 * 0.15, y: 0, z: -0.08 };
            pose.head = {
                x: Math.sin(t * 3.2) * 0.04,
                y: Math.cos(t * 1.8) * 0.06,
                z: Math.sin(t * 2.3) * 0.05
            };
        }

        const blend = this.activeAction ? 0.14 : 0.08;
        for (const [boneName, targetRot] of Object.entries(pose)) {
            this._lerpBone(boneName, targetRot, blend);
        }
    }

    _updateBlink(delta) {
        if (!this.vrm?.expressionManager) return;

        this.blinkTimer += delta;
        if (!this.isBlinking && this.blinkTimer >= this.nextBlinkDelay) {
            this.isBlinking = true;
            this.blinkProgress = 0;
            this.blinkTimer = 0;
            this.nextBlinkDelay = 2.4 + Math.random() * 3.2;
        }

        if (this.isBlinking) {
            this.blinkProgress += delta * 9.5;
            const val = Math.sin(Math.min(this.blinkProgress, Math.PI));
            this.vrm.expressionManager.setValue('blink', Math.max(0, val));
            if (this.blinkProgress >= Math.PI) {
                this.isBlinking = false;
                this.vrm.expressionManager.setValue('blink', 0);
            }
        }
    }

    _updateExpressions(t) {
        const em = this.vrm?.expressionManager;
        if (!em) return;

        let effectiveEmotion = this.targetEmotion;
        let effectiveIntensity = this.emotionIntensity;

        if (this.activeAction === 'wave' || this.activeAction === 'cheer') {
            effectiveEmotion = 'happy';
            effectiveIntensity = 0.9;
        } else if (this.activeAction === 'shy') {
            effectiveEmotion = 'relaxed';
            effectiveIntensity = 0.85;
        }

        const emotionMap = {
            happy: 'happy',
            joy: 'happy',
            excited: 'happy',
            sad: 'sad',
            angry: 'angry',
            surprised: 'surprised',
            relaxed: 'relaxed',
            calm: 'relaxed'
        };

        const activeExp = emotionMap[effectiveEmotion] || null;
        const candidates = ['happy', 'sad', 'angry', 'surprised', 'relaxed'];

        for (const name of candidates) {
            const current = em.getValue(name) || 0;
            const target = name === activeExp ? Math.min(0.75, effectiveIntensity * 0.65) : 0;
            em.setValue(name, THREE.MathUtils.lerp(current, target, 0.08));
        }

        // Lip-sync when speaking; keep mouth closed when idle
        if (this.isSpeaking) {
            const wave1 = Math.max(0, Math.sin(t * 15.0) * 0.55 + Math.sin(t * 23.0) * 0.25);
            const wave2 = Math.max(0, Math.cos(t * 11.0) * 0.4);
            em.setValue('aa', Math.min(0.85, wave1));
            em.setValue('ih', Math.min(0.45, wave2));
            em.setValue('ou', Math.max(0, Math.sin(t * 8.5) * 0.3));
        } else {
            for (const viseme of ['aa', 'ih', 'ou', 'ee', 'oh']) {
                const cur = em.getValue(viseme) || 0;
                em.setValue(viseme, cur > 0.001 ? THREE.MathUtils.lerp(cur, 0, 0.25) : 0);
            }
        }
    }

    _updateLookAt() {
        const targetX = this.mouseNDC.x * 0.65;
        const targetY = 1.42 + this.mouseNDC.y * 0.35;
        this.lookAtTarget.position.lerp(new THREE.Vector3(targetX, targetY, 2.0), 0.08);
    }

    _animate() {
        requestAnimationFrame(() => this._animate());

        const delta = Math.min(this.clock.getDelta(), 0.05);
        this.elapsedTime += delta;

        if (this.stars) {
            this.stars.rotation.y += delta * 0.012;
        }

        if (this.vrm) {
            this._updateBodyAndHands(this.elapsedTime, delta);
            this._updateBlink(delta);
            this._updateExpressions(this.elapsedTime);
            this._updateLookAt();
            this.vrm.update(delta);
        }

        this.controls.update();
        this.renderer.render(this.scene, this.camera);
    }
}
