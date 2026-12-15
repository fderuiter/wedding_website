import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { ContactForcePayload } from '@react-three/rapier';
import { RigidBodyType } from '@dimforge/rapier3d-compat';
import { RapierRigidBody } from '@react-three/rapier';
import { useTheme } from '../../../components/ThemeProvider';
import type { Scene3DAnimationId } from '@/lib/theme/scene3d';
import { ANIMATION_REGISTRY } from '../registry';

const MAX_FRAME_DELTA = 0.1;
const REFERENCE_FPS = 60;

const tempQuaternion = new THREE.Quaternion();
const tempDeltaQuaternion = new THREE.Quaternion();
const tempEuler = new THREE.Euler();
const tempVector = new THREE.Vector3();

interface UseHeartPhysicsProps {
  mainRbRef: React.RefObject<RapierRigidBody>
  leftRbRef: React.RefObject<RapierRigidBody>
  rightRbRef: React.RefObject<RapierRigidBody>
  groupRef: React.RefObject<THREE.Group>
  isBroken: boolean
  reduceMotion: boolean
  isPaused?: boolean
  isKeyboardControlled?: boolean
  interacted: boolean
  viewportWidth: number
  viewportHeight: number
  pulseSpeed: number
  animationPreset?: Scene3DAnimationId
  isBreakable?: boolean
  breakHeart: () => void
  setShowEasterEgg: (show: boolean) => void
}

export function useHeartPhysics({
  mainRbRef,
  leftRbRef,
  rightRbRef,
  groupRef,
  isBroken,
  reduceMotion,
  isPaused = false,
  isKeyboardControlled = false,
  interacted,
  viewportWidth,
  viewportHeight,
  pulseSpeed,
  animationPreset = 'classic-spin',
  isBreakable = true,
  breakHeart,
  setShowEasterEgg
}: UseHeartPhysicsProps) {

  const { physics } = useTheme();
  const wasInSecretSpot = useRef(false);

  const handleContactForce = (payload: ContactForcePayload) => {
    if (isBreakable && !isBroken && payload.totalForceMagnitude > physics.breakForceThreshold) {
      breakHeart();
    }
  };

  useEffect(() => {
    const mainRb = mainRbRef.current;
    const leftRb = leftRbRef.current;
    const rightRb = rightRbRef.current;

    if (!mainRb || !leftRb || !rightRb) {
      return;
    }

    if (isBroken) {
      // Heart just broke
      const position = mainRb.translation();
      const rotation = mainRb.rotation();
      const linvel = mainRb.linvel();
      const angvel = mainRb.angvel();

      // Disable main heart physics (not just hide visually)
      mainRb.setEnabled(false);

      // Enable broken pieces physics
      leftRb.setEnabled(true);
      leftRb.setBodyType(RigidBodyType.Dynamic, true);
      rightRb.setEnabled(true);
      rightRb.setBodyType(RigidBodyType.Dynamic, true);

      leftRb.setTranslation(position, true);
      leftRb.setRotation(rotation, true);
      leftRb.setLinvel(linvel, true);
      leftRb.setAngvel(angvel, true);

      rightRb.setTranslation(position, true);
      rightRb.setRotation(rotation, true);
      rightRb.setLinvel(linvel, true);
      rightRb.setAngvel(angvel, true);

      // Apply explosion
      if (!reduceMotion) {
        leftRb.applyImpulse(physics.explosionImpulseLeft, true);
        rightRb.applyImpulse(physics.explosionImpulseRight, true);

        const torqueStrength = physics.explosionTorqueStrength;
        const leftTorque = {
          x: (Math.random() - 0.5) * torqueStrength,
          y: (Math.random() - 0.5) * torqueStrength,
          z: (Math.random() - 0.5) * torqueStrength,
        };
        const rightTorque = {
          x: (Math.random() - 0.5) * torqueStrength,
          y: (Math.random() - 0.5) * torqueStrength,
          z: (Math.random() - 0.5) * torqueStrength,
        };
        leftRb.applyTorqueImpulse(leftTorque, true);
        rightRb.applyTorqueImpulse(rightTorque, true);
      }

    } else {
      // Heart is reforming - reset shard physics completely
      leftRb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      leftRb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      leftRb.setTranslation({ x: 0, y: 0, z: 0 }, true);
      leftRb.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      leftRb.setBodyType(RigidBodyType.Fixed, true);
      leftRb.setEnabled(false);

      rightRb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      rightRb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      rightRb.setTranslation({ x: 0, y: 0, z: 0 }, true);
      rightRb.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      rightRb.setBodyType(RigidBodyType.Fixed, true);
      rightRb.setEnabled(false);

      // Re-enable main heart
      mainRb.setEnabled(true);
      mainRb.setBodyType(RigidBodyType.Dynamic, true);
      mainRb.setTranslation({ x: 0, y: 0, z: 0 }, true);
      mainRb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      mainRb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }, [isBroken, reduceMotion, mainRbRef, leftRbRef, rightRbRef, physics]);

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();
    const clampedDelta = Number.isFinite(delta) ? Math.min(Math.max(delta, 0), MAX_FRAME_DELTA) : 0;
    const frameScale = clampedDelta * REFERENCE_FPS;
    const animPreset = ANIMATION_REGISTRY[animationPreset] ?? ANIMATION_REGISTRY['classic-spin'];
    const motion =
      !reduceMotion && !isPaused
        ? animPreset.computeFrame({
          elapsedTime: t,
          pulseSpeed,
          pulseScaleMultiplier: physics.pulseScaleMultiplier,
          idleRotationSpeed: physics.idleRotationSpeed,
        })
        : null;

    if (mainRbRef.current && !isBroken) {
      const position = mainRbRef.current.translation();

      // Easter egg logic
      const secretSpotX = viewportWidth / 2 - 2;
      const secretSpotY = viewportHeight / 2 - 2;
      const isInSecretSpot = position.x > secretSpotX && position.y > secretSpotY;
      if (isInSecretSpot !== wasInSecretSpot.current) {
        wasInSecretSpot.current = isInSecretSpot;
        setShowEasterEgg(isInSecretSpot);
      }

      if (!interacted) {
        if (
          motion &&
          frameScale > 0 &&
          (motion.deltaEulerX !== 0 || motion.deltaEulerY !== 0 || motion.deltaEulerZ !== 0)
        ) {
          const rotation = mainRbRef.current.rotation();
          if (typeof tempQuaternion.set === 'function') {
            tempQuaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
          } else {
            tempQuaternion.x = rotation.x;
            tempQuaternion.y = rotation.y;
            tempQuaternion.z = rotation.z;
            tempQuaternion.w = rotation.w;
          }
          const scaledDeltaX = motion.deltaEulerX * frameScale;
          const scaledDeltaY = motion.deltaEulerY * frameScale;
          const scaledDeltaZ = motion.deltaEulerZ * frameScale;
          if (typeof tempEuler.set === 'function') {
            tempEuler.set(scaledDeltaX, scaledDeltaY, scaledDeltaZ);
          } else {
            tempEuler.x = scaledDeltaX;
            tempEuler.y = scaledDeltaY;
            tempEuler.z = scaledDeltaZ;
          }
          if (typeof tempDeltaQuaternion.setFromEuler === 'function') {
            tempDeltaQuaternion.setFromEuler(tempEuler);
          }
          if (typeof tempQuaternion.premultiply === 'function') {
            tempQuaternion.premultiply(tempDeltaQuaternion);
          }
          if (typeof tempQuaternion.normalize === 'function') {
            tempQuaternion.normalize();
          }
          mainRbRef.current.setRotation(tempQuaternion, true);
        }
      } else if (!isKeyboardControlled) {
        const distance = Math.sqrt(position.x ** 2 + position.y ** 2);
        if (distance > 0.1) {
          if (!reduceMotion && !isPaused) {
            if (typeof tempVector.set === 'function') {
              tempVector.set(-position.x, -position.y, 0);
            } else {
              tempVector.x = -position.x;
              tempVector.y = -position.y;
              tempVector.z = 0;
            }
            if (typeof tempVector.normalize === 'function') {
              tempVector.normalize();
            }
            if (typeof tempVector.multiplyScalar === 'function') {
              tempVector.multiplyScalar(physics.returnForceMultiplier);
            }
            mainRbRef.current.addForce(tempVector, true);
          } else if (reduceMotion) {
            mainRbRef.current.setTranslation({ x: 0, y: 0, z: position.z }, true);
            mainRbRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
          } else {
            mainRbRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
            mainRbRef.current.setAngvel({ x: 0, y: 0, z: 0 }, true);
          }
        } else {
          mainRbRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
        }
      }
    }

    if (motion) {
      if (groupRef.current) {
        groupRef.current.scale.set(motion.scale, motion.scale, motion.scale);
        groupRef.current.position?.set?.(0, motion.offsetY, 0);
      }
    } else {
      if (groupRef.current) {
        groupRef.current.scale.set(1, 1, 1);
        groupRef.current.position?.set?.(0, 0, 0);
      }
    }
  });

  return { handleContactForce };
}
