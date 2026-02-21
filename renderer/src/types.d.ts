import type { StudyApi } from "@shared/types";

declare global {
  interface Window {
    studyApi: StudyApi;
  }
}

export {};
