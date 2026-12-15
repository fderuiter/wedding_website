import { useRef } from 'react';
import { render } from '@testing-library/react';
import * as THREE from 'three';
import type { Scene3DAnimationId } from '@/lib/theme/scene3d';
import { useHeartPhysics } from '../hooks/useHeartPhysics';
import { PHYSICS_CONSTANTS } from '../constants';

let frameCallback: ((state: any, delta: number) => void) | null = null;

jest.mock('@react-three/fiber', () => ({
  useFrame: (cb: any) => {
    frameCallback = cb;
  },
}));

describe('useHeartPhysics Hook', () => {
  let mockMainRb: any;
  let mockLeftRb: any;
  let mockRightRb: any;
  let mockGroup: any;
  let setShowEasterEgg: jest.Mock;
  let breakHeart: jest.Mock;

  const createMockRb = () => ({
    translation: jest.fn(() => ({ x: 0, y: 0, z: 0 })),
    rotation: jest.fn(() => ({ x: 0, y: 0, z: 0, w: 1 })),
    linvel: jest.fn(() => ({ x: 0, y: 0, z: 0 })),
    angvel: jest.fn(() => ({ x: 0, y: 0, z: 0 })),
    setRotation: jest.fn(),
    addForce: jest.fn(),
    setTranslation: jest.fn(),
    setLinvel: jest.fn(),
    setAngvel: jest.fn(),
    setEnabled: jest.fn(),
    setBodyType: jest.fn(),
    applyImpulse: jest.fn(),
    applyTorqueImpulse: jest.fn(),
  });

  beforeEach(() => {
    frameCallback = null;
    setShowEasterEgg = jest.fn();
    breakHeart = jest.fn();

    mockMainRb = createMockRb();
    mockLeftRb = createMockRb();
    mockRightRb = createMockRb();
    mockGroup = {
      scale: {
        set: jest.fn(),
      },
    };
  });

  function TestComponent({
    interacted = false,
    reduceMotion = false,
    isPaused = false,
    isKeyboardControlled = false,
    isBroken = false,
    animationPreset = 'classic-spin',
  }: {
    interacted?: boolean;
    reduceMotion?: boolean;
    isPaused?: boolean;
    isKeyboardControlled?: boolean;
    isBroken?: boolean;
    animationPreset?: Scene3DAnimationId;
  }) {
    const mainRbRef = useRef(mockMainRb);
    const leftRbRef = useRef(mockLeftRb);
    const rightRbRef = useRef(mockRightRb);
    const groupRef = useRef(mockGroup);
    useHeartPhysics({
      mainRbRef,
      leftRbRef,
      rightRbRef,
      groupRef,
      isBroken,
      reduceMotion,
      isPaused,
      isKeyboardControlled,
      interacted,
      viewportWidth: 10,
      viewportHeight: 7.5,
      pulseSpeed: 1.5,
      animationPreset,
      breakHeart,
      setShowEasterEgg,
    });
    return null;
  }

  it('updates idle rotation on each frame using static singletons without new allocations', () => {
    render(<TestComponent interacted={false} reduceMotion={false} />);
    expect(frameCallback).not.toBeNull();

    const mockState = { clock: { getElapsedTime: () => 1.0 } };
    const delta = 0.016;
    frameCallback!(mockState, delta);

    expect(mockMainRb.setRotation).toHaveBeenCalledTimes(1);
    const firstPassedRotation = mockMainRb.setRotation.mock.calls[0][0];
    expect(firstPassedRotation).toBeInstanceOf(THREE.Quaternion);

    const expectedDeltaQuat = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0, PHYSICS_CONSTANTS.IDLE_ROTATION_SPEED * delta * 60, 0),
    );
    const expectedQuat = new THREE.Quaternion(0, 0, 0, 1).premultiply(expectedDeltaQuat).normalize();

    expect(firstPassedRotation.x).toBeCloseTo(expectedQuat.x, 5);
    expect(firstPassedRotation.y).toBeCloseTo(expectedQuat.y, 5);
    expect(firstPassedRotation.z).toBeCloseTo(expectedQuat.z, 5);
    expect(firstPassedRotation.w).toBeCloseTo(expectedQuat.w, 5);

    // Calling a second frame reuses the exact same module-scope Quaternion instance
    frameCallback!(mockState, delta);
    expect(mockMainRb.setRotation).toHaveBeenCalledTimes(2);
    expect(mockMainRb.setRotation.mock.calls[1][0]).toBe(firstPassedRotation);
  });

  it.each<Scene3DAnimationId>([
    'classic-spin',
    'gentle-float',
    'heartbeat-pulse',
    'waltz-orbit',
  ])('rotates %s smoothly past 90° and 180° over 5,000 frames without gimbal lock or oscillation', (preset) => {
    const currentRotation = { x: 0, y: 0, z: 0, w: 1 };
    mockMainRb.rotation.mockImplementation(() => ({ ...currentRotation }));
    mockMainRb.setRotation.mockImplementation((quat: THREE.Quaternion) => {
      currentRotation.x = quat.x;
      currentRotation.y = quat.y;
      currentRotation.z = quat.z;
      currentRotation.w = quat.w;
    });

    render(<TestComponent interacted={false} reduceMotion={false} animationPreset={preset} />);
    expect(frameCallback).not.toBeNull();

    const totalFrames = 5000;
    const delta = 1 / 60;
    const forward = new THREE.Vector3();
    const quatSnapshot = new THREE.Quaternion();

    let elapsedTime = 0;
    let prevHeading = 0;
    let cumulativeYaw = 0;
    let passed90 = false;
    let passed180 = false;

    for (let frame = 0; frame < totalFrames; frame += 1) {
      elapsedTime += delta;
      frameCallback!({ clock: { getElapsedTime: () => elapsedTime } }, delta);

      quatSnapshot.set(
        currentRotation.x,
        currentRotation.y,
        currentRotation.z,
        currentRotation.w,
      );
      expect(quatSnapshot.length()).toBeCloseTo(1, 5);

      forward.set(0, 0, 1).applyQuaternion(quatSnapshot);
      const heading = Math.atan2(forward.x, forward.z);
      let step = heading - prevHeading;
      if (step > Math.PI) step -= 2 * Math.PI;
      if (step < -Math.PI) step += 2 * Math.PI;

      expect(step).toBeGreaterThan(0);
      cumulativeYaw += step;
      prevHeading = heading;

      if (cumulativeYaw >= Math.PI / 2) passed90 = true;
      if (cumulativeYaw >= Math.PI) passed180 = true;
    }

    expect(passed90).toBe(true);
    expect(passed180).toBe(true);
    expect(cumulativeYaw).toBeGreaterThan(Math.PI);
  });

  it('produces identical total rotation across 60Hz and 120Hz frame deltas', () => {
    const simulate = (frames: number, delta: number) => {
      const currentRotation = { x: 0, y: 0, z: 0, w: 1 };
      mockMainRb = createMockRb();
      mockMainRb.rotation.mockImplementation(() => ({ ...currentRotation }));
      mockMainRb.setRotation.mockImplementation((quat: THREE.Quaternion) => {
        currentRotation.x = quat.x;
        currentRotation.y = quat.y;
        currentRotation.z = quat.z;
        currentRotation.w = quat.w;
      });

      const { unmount } = render(
        <TestComponent interacted={false} reduceMotion={false} animationPreset="classic-spin" />,
      );

      let elapsedTime = 0;
      for (let i = 0; i < frames; i += 1) {
        elapsedTime += delta;
        frameCallback!({ clock: { getElapsedTime: () => elapsedTime } }, delta);
      }

      unmount();
      return currentRotation;
    };

    const at60Hz = simulate(60, 1 / 60);
    const at120Hz = simulate(120, 1 / 120);

    expect(at120Hz.x).toBeCloseTo(at60Hz.x, 6);
    expect(at120Hz.y).toBeCloseTo(at60Hz.y, 6);
    expect(at120Hz.z).toBeCloseTo(at60Hz.z, 6);
    expect(at120Hz.w).toBeCloseTo(at60Hz.w, 6);
  });

  it('clamps large tab-resume frame deltas to 0.1s and ignores non-positive deltas', () => {
    render(<TestComponent interacted={false} reduceMotion={false} animationPreset="classic-spin" />);
    const mockState = { clock: { getElapsedTime: () => 1.0 } };

    frameCallback!(mockState, 0);
    frameCallback!(mockState, -0.5);
    expect(mockMainRb.setRotation).not.toHaveBeenCalled();

    frameCallback!(mockState, 2.0);
    expect(mockMainRb.setRotation).toHaveBeenCalledTimes(1);
    const spikeQuat = mockMainRb.setRotation.mock.calls[0][0].clone();

    mockMainRb.setRotation.mockClear();
    frameCallback!(mockState, 0.1);
    expect(mockMainRb.setRotation).toHaveBeenCalledTimes(1);
    const clampedQuat = mockMainRb.setRotation.mock.calls[0][0].clone();

    expect(spikeQuat.x).toBeCloseTo(clampedQuat.x, 6);
    expect(spikeQuat.y).toBeCloseTo(clampedQuat.y, 6);
    expect(spikeQuat.z).toBeCloseTo(clampedQuat.z, 6);
    expect(spikeQuat.w).toBeCloseTo(clampedQuat.w, 6);
  });

  it('keeps still-monument stationary with zero setRotation calls', () => {
    render(
      <TestComponent interacted={false} reduceMotion={false} animationPreset="still-monument" />,
    );
    const mockState = { clock: { getElapsedTime: () => 1.0 } };

    for (let i = 0; i < 60; i += 1) {
      frameCallback!(mockState, 1 / 60);
    }

    expect(mockMainRb.setRotation).not.toHaveBeenCalled();
  });

  it('computes return force correctly using static vector singleton when interacted', () => {
    mockMainRb.translation.mockReturnValue({ x: 3, y: 4, z: 0 });
    render(<TestComponent interacted={true} reduceMotion={false} />);

    const mockState = { clock: { getElapsedTime: () => 1.0 } };
    frameCallback!(mockState, 0.016);

    expect(mockMainRb.addForce).toHaveBeenCalledTimes(1);
    const passedForce = mockMainRb.addForce.mock.calls[0][0];
    expect(passedForce).toBeInstanceOf(THREE.Vector3);

    // Vector from (3,4,0) towards origin is (-3, -4, 0). Length = 5. Normalized = (-0.6, -0.8, 0).
    const expectedX = -0.6 * PHYSICS_CONSTANTS.RETURN_FORCE_MULTIPLIER;
    const expectedY = -0.8 * PHYSICS_CONSTANTS.RETURN_FORCE_MULTIPLIER;

    expect(passedForce.x).toBeCloseTo(expectedX, 5);
    expect(passedForce.y).toBeCloseTo(expectedY, 5);
    expect(passedForce.z).toBeCloseTo(0, 5);
  });

  it('triggers easter egg when position is inside secret spot using primitive calculation', () => {
    // Secret spot threshold: x > 10/2 - 2 = 3, y > 7.5/2 - 2 = 1.75
    mockMainRb.translation.mockReturnValue({ x: 4, y: 2, z: 0 });
    render(<TestComponent interacted={false} reduceMotion={false} />);

    const mockState = { clock: { getElapsedTime: () => 1.0 } };
    frameCallback!(mockState, 0.016);

    expect(setShowEasterEgg).toHaveBeenCalledWith(true);
  });

  it('halts idle rotation, pulsing, and return force drift when isPaused is true', () => {
    const { rerender } = render(
      <TestComponent interacted={false} reduceMotion={false} isPaused={true} />,
    );
    const mockState = { clock: { getElapsedTime: () => 1.0 } };

    frameCallback!(mockState, 0.016);
    expect(mockMainRb.setRotation).not.toHaveBeenCalled();
    expect(mockGroup.scale.set).toHaveBeenCalledWith(1, 1, 1);

    mockMainRb.translation.mockReturnValue({ x: 3, y: 4, z: 0 });
    rerender(<TestComponent interacted={true} reduceMotion={false} isPaused={true} />);

    frameCallback!(mockState, 0.016);
    expect(mockMainRb.addForce).not.toHaveBeenCalled();
    expect(mockMainRb.setLinvel).toHaveBeenCalledWith({ x: 0, y: 0, z: 0 }, true);
    expect(mockMainRb.setAngvel).toHaveBeenCalledWith({ x: 0, y: 0, z: 0 }, true);
  });

  it('preserves kinematic keyboard position into Easter egg zone under reduceMotion and isPaused without snapping to origin', () => {
    mockMainRb.translation.mockReturnValue({ x: 4, y: 2, z: 0 });
    const { rerender } = render(
      <TestComponent
        interacted={true}
        reduceMotion={true}
        isPaused={false}
        isKeyboardControlled={true}
      />,
    );

    const mockState = { clock: { getElapsedTime: () => 1.0 } };
    mockMainRb.setTranslation.mockClear();
    mockMainRb.addForce.mockClear();

    frameCallback!(mockState, 0.016);

    expect(setShowEasterEgg).toHaveBeenCalledWith(true);
    expect(mockMainRb.setTranslation).not.toHaveBeenCalled();
    expect(mockMainRb.addForce).not.toHaveBeenCalled();
    expect(mockGroup.scale.set).toHaveBeenCalledWith(1, 1, 1);

    // Also verify when isPaused is true with normal motion
    setShowEasterEgg.mockClear();
    mockMainRb.translation.mockReturnValue({ x: 0, y: 0, z: 0 });
    rerender(
      <TestComponent
        interacted={true}
        reduceMotion={false}
        isPaused={true}
        isKeyboardControlled={true}
      />,
    );
    mockMainRb.setTranslation.mockClear();
    frameCallback!(mockState, 0.016);
    expect(setShowEasterEgg).toHaveBeenCalledWith(false);

    mockMainRb.translation.mockReturnValue({ x: 4.1, y: 2.5, z: 0 });
    frameCallback!(mockState, 0.016);
    expect(setShowEasterEgg).toHaveBeenCalledWith(true);
    expect(mockMainRb.addForce).not.toHaveBeenCalled();
    expect(mockMainRb.setTranslation).not.toHaveBeenCalled();
  });
});
