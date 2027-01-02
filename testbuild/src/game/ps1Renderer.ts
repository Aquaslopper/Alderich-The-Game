import * as THREE from 'three';
import { SCREEN_W, SCREEN_H, MIST_RGB } from './constants';

import envUrl from '../assets/ps1/env_atlas.png';
import owUrl from '../assets/ps1/ow_atlas.png';
import villageUrl from '../assets/ps1/village_atlas.png';
import fxUrl from '../assets/ps1/fx_atlas.png';
import uiUrl from '../assets/ps1/ui_atlas.png';
import iconsUrl from '../assets/ps1/icons_atlas.png';
import heroUrl from '../assets/ps1/hero_atlas.png';
import wardenUrl from '../assets/ps1/npc_warden.png';
import merchantUrl from '../assets/ps1/npc_merchant.png';
import lampkeeperUrl from '../assets/ps1/npc_lampkeeper.png';
import smithUrl from '../assets/ps1/npc_smith.png';
import priestUrl from '../assets/ps1/npc_priest.png';
import sentinelUrl from '../assets/ps1/enemy_sentinel.png';
import skeletonUrl from '../assets/ps1/enemy_skeleton.png';
import wraithUrl from '../assets/ps1/enemy_wraith.png';
import revenantUrl from '../assets/ps1/enemy_revenant.png';
import wightUrl from '../assets/ps1/enemy_wight.png';
import bossUrl from '../assets/ps1/boss_atlas.png';

// Exported URLs (inlined as data URIs by singlefile builds; also fetched into the source zip).
export const ASSET_URLS: Record<string, string> = {
  env_atlas: envUrl,
  ow_atlas: owUrl,
  village_atlas: villageUrl,
  fx_atlas: fxUrl,
  ui_atlas: uiUrl,
  icons_atlas: iconsUrl,
  hero_atlas: heroUrl,
  npc_warden: wardenUrl,
  npc_merchant: merchantUrl,
  npc_lampkeeper: lampkeeperUrl,
  npc_smith: smithUrl,
  npc_priest: priestUrl,
  enemy_sentinel: sentinelUrl,
  enemy_skeleton: skeletonUrl,
  enemy_wraith: wraithUrl,
  enemy_revenant: revenantUrl,
  enemy_wight: wightUrl,
  boss_atlas: bossUrl,
};

export interface PS1Assets {
  textures: Record<string, THREE.Texture>;
  images: Record<string, HTMLImageElement>;
}

// Short names for world builders using tile sheets
export const ATLAS_DIMS: Record<string, { w: number; h: number }> = {
  env: { w: 256, h: 256 },
  ow: { w: 256, h: 256 },
  village: { w: 256, h: 256 },
  fx: { w: 256, h: 128 },
};

export function atlasTextureKey(shortName: string): string {
  if (shortName === 'env') return 'env_atlas';
  if (shortName === 'ow') return 'ow_atlas';
  if (shortName === 'village') return 'village_atlas';
  if (shortName === 'fx') return 'fx_atlas';
  return shortName;
}

let assetsPromise: Promise<PS1Assets> | null = null;

export function loadPS1Assets(): Promise<PS1Assets> {
  if (assetsPromise) return assetsPromise;
  assetsPromise = (async () => {
    THREE.ColorManagement.enabled = false;
    const texLoader = new THREE.TextureLoader();
    const keys = Object.keys(ASSET_URLS);
    const textures: Record<string, THREE.Texture> = {};
    const images: Record<string, HTMLImageElement> = {};
    await Promise.all(
      keys.map(async (k) => {
        const url = ASSET_URLS[k];
        const tex = await texLoader.loadAsync(url);
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.colorSpace = THREE.NoColorSpace;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        textures[k] = tex;
        const img = new Image();
        img.src = url;
        await img.decode().catch(() => {});
        images[k] = img;
      }),
    );
    return { textures, images };
  })();
  return assetsPromise;
}

/** Injects GTE-style vertex snapping into Three.js materials. */
export function injectVertexSnap<T extends THREE.Material>(mat: T): T {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `
      vec4 mvPosition = vec4( transformed, 1.0 );
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
      #endif
      mvPosition = modelViewMatrix * mvPosition;
      gl_Position = projectionMatrix * mvPosition;
      if (gl_Position.w > 0.2) {
        vec2 ndc = gl_Position.xy / gl_Position.w;
        vec2 snapped = floor(ndc * vec2(160.0, 120.0) + 0.5) / vec2(160.0, 120.0);
        gl_Position.xy = snapped * gl_Position.w;
      }
      `,
    );
  };
  return mat;
}

export function ps1LitMaterial(map: THREE.Texture, side: THREE.Side = THREE.FrontSide) {
  const m = new THREE.MeshLambertMaterial({
    map,
    side,
    vertexColors: true,
  });
  return injectVertexSnap(m);
}

export function ps1BasicTexMaterial(map: THREE.Texture, vertexColors = true) {
  const m = new THREE.MeshBasicMaterial({
    map,
    vertexColors,
    side: THREE.DoubleSide,
  });
  return injectVertexSnap(m);
}

/** Renders a 320x240 PS1 framebuffer, quantizes to 15-bit colour with Bayer dithering. */
export class PS1Renderer {
  renderer: THREE.WebGLRenderer;
  rt: THREE.WebGLRenderTarget;
  postScene: THREE.Scene;
  postCam: THREE.OrthographicCamera;
  postMat: THREE.ShaderMaterial;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  ambient: THREE.AmbientLight;
  hemi: THREE.HemisphereLight;
  dirLight: THREE.DirectionalLight;

  constructor(canvas: HTMLCanvasElement) {
    THREE.ColorManagement.enabled = false;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(SCREEN_W, SCREEN_H, false);
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = true;

    this.rt = new THREE.WebGLRenderTarget(SCREEN_W, SCREEN_H, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
    });
    this.rt.texture.colorSpace = THREE.NoColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(MIST_RGB[0] / 255, MIST_RGB[1] / 255, MIST_RGB[2] / 255);
    this.scene.fog = new THREE.Fog(this.scene.background.getHex(), 40, 210);

    // Focal length 240 on 320x240 PS1 viewport corresponds to ~52 deg vertical FOV.
    this.camera = new THREE.PerspectiveCamera(52, SCREEN_W / SCREEN_H, 0.4, 520);

    this.ambient = new THREE.AmbientLight(0xffffff, 0.72);
    this.hemi = new THREE.HemisphereLight(0x9aa8c0, 0x2b2a28, 0.55);
    this.dirLight = new THREE.DirectionalLight(0xffeed4, 0.55);
    this.dirLight.position.set(40, 90, 25);
    this.scene.add(this.ambient, this.hemi, this.dirLight);

    this.postScene = new THREE.Scene();
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: this.rt.texture },
        uDither: { value: 1.0 },
      },
      depthTest: false,
      depthWrite: false,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform float uDither;
        varying vec2 vUv;
        float bayer2(vec2 a) {
          a = floor(a);
          return fract(a.x * 0.5 + a.y * a.y * 0.75);
        }
        void main() {
          vec3 col = texture2D(tDiffuse, vUv).rgb;
          float b = bayer2(gl_FragCoord.xy * 0.5) * 0.25 + bayer2(gl_FragCoord.xy);
          float d = (b - 0.46875) * uDither;
          col = floor(col * 31.0 + 0.5 + d * 1.4) / 31.0;
          vec2 q = vUv - 0.5;
          col *= 1.0 - dot(q, q) * 0.28;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.postMat);
    this.postScene.add(quad);
  }

  setFog(hex: number, near: number, far: number) {
    (this.scene.background as THREE.Color).setHex(hex);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.setHex(hex);
      this.scene.fog.near = near;
      this.scene.fog.far = far;
    } else {
      this.scene.fog = new THREE.Fog(hex, near, far);
    }
    this.renderer.setClearColor(hex);
  }

  renderScene(scene: THREE.Scene) {
    this.renderer.setRenderTarget(this.rt);
    this.renderer.clear();
    this.renderer.render(scene, this.camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCam);
  }

  dispose() {
    this.rt.dispose();
    this.postMat.dispose();
    this.renderer.dispose();
  }
}
