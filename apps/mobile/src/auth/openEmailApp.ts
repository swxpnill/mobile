import * as IntentLauncher from 'expo-intent-launcher';

/** Android's FLAG_ACTIVITY_NEW_TASK: the email app opens as its own task, so Back returns here. */
const FLAG_ACTIVITY_NEW_TASK = 268435456;

/**
 * Opens the phone's email app on its inbox (canvas E3 "Open email app"). False when nothing can
 * open it (no email app, or not Android), so the screen can hide the button or say so.
 */
export async function openEmailApp(): Promise<boolean> {
  try {
    await IntentLauncher.startActivityAsync('android.intent.action.MAIN', {
      category: 'android.intent.category.APP_EMAIL',
      flags: FLAG_ACTIVITY_NEW_TASK,
    });
    return true;
  } catch {
    return false;
  }
}
