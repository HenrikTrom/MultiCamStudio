import { configureDemo } from "../build/modules/MultiCamStudio/frontend/src/api/runtime";
import { mountApp } from "../build/modules/MultiCamStudio/frontend/src/mount";
import { demoFetch, demoAssetUrl } from "./backend";
import { attachVideo } from "./playback";

configureDemo({ fetch: demoFetch, assetUrl: demoAssetUrl, attachVideo });
mountApp();
