// forge appstore — the rules. Original text written for forgekit from Apple's and Google's own
// pages, each with the page it rests on and the date it was checked. A rule whose current
// wording was not confirmed on an official page is `info` with "check the current guideline".
// A clean scan is not an approval: reviewers judge far more than files can show.

const CHECKED = "2026-11-29";
const APPLE_GUIDELINES = "https://developer.apple.com/app-store/review/guidelines/";
const APPLE_RR =
  "https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api";
const PLAY = (id) => `https://support.google.com/googleplay/android-developer/answer/${id}`;

/** @typedef {{id: string, platform: "ios"|"android", level: "error"|"warn"|"info", title: string, fix: string, source: string, checked: string}} Rule */

export const RULES = /** @type {Rule[]} */ (
  [
    {
      id: "ios.purpose-string",
      platform: "ios",
      level: "error",
      title: "a protected resource is used without its purpose string in Info.plist",
      fix: "add the NS…UsageDescription key with a sentence that says why the app needs it",
      source: "https://developer.apple.com/documentation/bundleresources/protected-resources",
    },
    {
      id: "ios.purpose-string-likely",
      platform: "ios",
      level: "warn",
      title:
        "code or a package that often needs a purpose string is present, and the string is missing",
      fix: "check whether the app asks for this permission; if it does, add the NS…UsageDescription key",
      source: "https://developer.apple.com/documentation/bundleresources/protected-resources",
    },
    {
      id: "ios.purpose-string-empty",
      platform: "ios",
      level: "error",
      title: "a purpose string is empty",
      fix: "write what the app does with the resource, in the user's terms",
      source: "https://developer.apple.com/documentation/bundleresources/protected-resources",
    },
    {
      id: "ios.purpose-string-vague",
      platform: "ios",
      level: "warn",
      title: "a purpose string is very short or reads like a placeholder",
      fix: 'say what the resource is used for, for example "to scan receipts you add to an expense"',
      source: "https://developer.apple.com/documentation/bundleresources/protected-resources",
    },
    {
      id: "ios.privacy-manifest",
      platform: "ios",
      level: "error",
      title: "no PrivacyInfo.xcprivacy in an app that uses required-reason APIs",
      fix: "add a privacy manifest to the app target (File > New > File > App Privacy)",
      source: "https://developer.apple.com/documentation/bundleresources/privacy-manifest-files",
    },
    {
      id: "ios.required-reason",
      platform: "ios",
      level: "error",
      title:
        "a required-reason API category is used but not declared in the privacy manifest (ITMS-91053)",
      fix: "add the category to NSPrivacyAccessedAPITypes with the approved reason that matches the use",
      source: APPLE_RR,
    },
    {
      id: "ios.required-reason-code",
      platform: "ios",
      level: "error",
      title: "a declared required-reason category has no reason, or a reason not approved for it",
      fix: "use one of the reason codes Apple lists for that category",
      source: APPLE_RR,
    },
    {
      id: "ios.tracking",
      platform: "ios",
      level: "warn",
      title: "App Tracking Transparency and the privacy manifest disagree",
      fix: "set NSPrivacyTracking and list NSPrivacyTrackingDomains when the app tracks; ask with ATTrackingManager before reading the advertising identifier",
      source: "https://developer.apple.com/documentation/apptrackingtransparency",
    },
    {
      id: "ios.account-deletion",
      platform: "ios",
      level: "warn",
      title: "the app creates accounts but no in-app account deletion was found (5.1.1(v))",
      fix: "let people start deleting their account from inside the app, not only by email or a website",
      source: "https://developer.apple.com/support/offering-account-deletion-in-your-app/",
    },
    {
      id: "ios.login-services",
      platform: "ios",
      level: "warn",
      title:
        "a third-party login is the primary account login and no equivalent option was found (4.8)",
      fix: "also offer a login that limits data to name and email, lets people hide their email and does not track them for ads without consent; Sign in with Apple meets this",
      source: `${APPLE_GUIDELINES}#login-services`,
    },
    {
      id: "ios.external-purchase",
      platform: "ios",
      level: "info",
      title: "a payment SDK is present: digital content must use In-App Purchase (3.1.1)",
      fix: "physical goods and services may use it; for digital content use In-App Purchase, except links allowed on the United States storefront or with an External Purchase Link entitlement (3.1.1(a)); check the current guideline",
      source: `${APPLE_GUIDELINES}#in-app-purchase`,
    },
    {
      // Apple, App Review Guidelines 3.1.1 "In-App Purchase", read 2026-11-30: "Any credits or
      // in-game currencies purchased via in-app purchase may not expire, and you should make sure
      // you have a restore mechanism for any restorable in-app purchases."
      id: "ios.restore-purchases",
      platform: "ios",
      level: "warn",
      title:
        "the app uses In-App Purchase and no way to restore purchases was found in the code (3.1.1)",
      fix: "add a Restore Purchases button that calls AppStore.sync() (StoreKit 2) or restoreCompletedTransactions (StoreKit 1), or the library's restore call (restorePurchases, getAvailablePurchases); consumables are not restorable. Apple says to call AppStore.sync() only after a user action",
      source: `${APPLE_GUIDELINES}#in-app-purchase`,
    },
    {
      id: "ios.placeholder",
      platform: "ios",
      level: "warn",
      title: "placeholder text is in the app (2.1)",
      fix: "remove placeholder text and temporary content before you submit",
      source: `${APPLE_GUIDELINES}#app-completeness`,
    },
    {
      id: "ios.privacy-policy",
      platform: "ios",
      level: "warn",
      title: "no in-app link to a privacy policy was found (5.1.1(i))",
      fix: "link the privacy policy inside the app where people can find it, and in App Store Connect",
      source: `${APPLE_GUIDELINES}#data-collection-and-storage`,
    },
    {
      id: "ios.ats",
      platform: "ios",
      level: "info",
      title: "App Transport Security is turned off for all connections (NSAllowsArbitraryLoads)",
      fix: "allow insecure loads only for the domains that need it; check the current guideline on the justification review asks for",
      source:
        "https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity",
    },
    {
      id: "android.target-sdk",
      platform: "android",
      level: "error",
      title: "targetSdk is below Google Play's requirement for new apps and updates",
      fix: "target Android 16 (API level 36); Wear OS and Android Automotive OS need 35, Android TV and Android XR 34",
      source: PLAY(11926878),
    },
    {
      id: "android.query-all-packages",
      platform: "android",
      level: "warn",
      title: "QUERY_ALL_PACKAGES needs a declaration in Play Console",
      fix: "list only the packages the app needs in <queries>, or declare why the core use needs broad visibility",
      source: PLAY(10158779),
    },
    {
      id: "android.background-location",
      platform: "android",
      level: "warn",
      title: "background location needs a declaration and review",
      fix: "use foreground location if the feature allows it; otherwise complete the location permissions declaration",
      source: PLAY(9799150),
    },
    {
      id: "android.photo-video",
      platform: "android",
      level: "warn",
      title: "READ_MEDIA_IMAGES or READ_MEDIA_VIDEO is restricted",
      fix: "use the Android photo picker unless broad photo or video access is the app's core use, then declare it",
      source: PLAY(14115180),
    },
    {
      id: "android.sms-call-log",
      platform: "android",
      level: "warn",
      title: "SMS or Call Log permissions are restricted to default handlers and listed exceptions",
      fix: "remove them, or complete the permissions declaration for an allowed use",
      source: PLAY(10208820),
    },
    {
      id: "android.debuggable",
      platform: "android",
      level: "warn",
      title: "android:debuggable is true in the main manifest",
      fix: "remove the attribute; the build type sets it, and release builds must not be debuggable",
      source: "https://developer.android.com/privacy-and-security/risks/android-debuggable",
    },
    {
      id: "android.cleartext",
      platform: "android",
      level: "warn",
      title: "cleartext HTTP is allowed",
      fix: "use HTTPS; if a host needs HTTP, allow it for that domain only in the network security config",
      source: "https://developer.android.com/privacy-and-security/risks/cleartext-communications",
    },
    {
      id: "android.data-safety",
      platform: "android",
      level: "info",
      title: "sensitive permissions found: declare the data they touch in the Data safety form",
      fix: "match each permission to the data types in Play Console's Data safety section, and link a privacy policy",
      source: PLAY(10787469),
    },
    {
      id: "android.manage-storage",
      platform: "android",
      level: "info",
      title: "MANAGE_EXTERNAL_STORAGE (all files access) is restricted",
      fix: "use the Storage Access Framework or MediaStore; check the current guideline on the all-files-access declaration",
      source: "https://developer.android.com/training/data-storage/manage-all-files",
    },
  ].map((r) => ({ ...r, checked: CHECKED }))
);

/** Rule by id. */
export const RULE = Object.fromEntries(RULES.map((r) => [r.id, r]));

/**
 * Required-reason API categories, the APIs Apple lists for each, and the approved reason codes,
 * from Apple's NSPrivacyAccessedAPIType documentation (checked 2026-11-29). Patterns match
 * native app code (Swift, Objective-C, C).
 */
export const REQUIRED_REASON = [
  {
    category: "NSPrivacyAccessedAPICategoryFileTimestamp",
    name: "file timestamp",
    code: /FileAttributeKey\.(?:creationDate|modificationDate)|\[\.(?:creationDate|modificationDate)\]|NSFile(?:Creation|Modification)Date|fileModificationDate|contentModificationDateKey|\bcreationDateKey|\bf?getattrlist(?:bulk|at)?\s*\(|\b[fl]?stat(?:at)?\s*\(/,
    reasons: ["DDA9.1", "C617.1", "3B52.1", "0A2A.1"],
  },
  {
    category: "NSPrivacyAccessedAPICategorySystemBootTime",
    name: "system boot time",
    code: /\bsystemUptime\b|\bmach_absolute_time\s*\(/,
    reasons: ["35F9.1", "8FFB.1", "3D61.1"],
  },
  {
    category: "NSPrivacyAccessedAPICategoryDiskSpace",
    name: "disk space",
    code: /volumeAvailableCapacity\w*Key|volumeTotalCapacityKey|FileAttributeKey\.system(?:Free)?Size|\[\.system(?:Free)?Size\]|NSFileSystem(?:Free)?Size|\bf?statv?fs\s*\(/,
    reasons: ["85F4.1", "E174.1", "7D9E.1", "B728.1"],
  },
  {
    category: "NSPrivacyAccessedAPICategoryActiveKeyboards",
    name: "active keyboards",
    code: /\bactiveInputModes\b/,
    reasons: ["3EC4.1", "54BD.1"],
  },
  {
    category: "NSPrivacyAccessedAPICategoryUserDefaults",
    name: "user defaults",
    code: /\b(?:NS)?UserDefaults\b/,
    reasons: ["CA92.1", "1C8F.1", "C56D.1", "AC6B.1"],
  },
];

/**
 * Protected resources: the purpose-string keys (any one satisfies), the native APIs that always
 * need them (`code`, an error), APIs that need them only in some uses (`maybe`, a warning: the
 * camera device for the torch, passcode-only authentication, EventKitUI sheets), and well-known
 * packages (npm, pub) whose native code may ask for them (a warning).
 */
export const IOS_PERMISSIONS = [
  {
    what: "camera",
    keys: ["NSCameraUsageDescription"],
    code: /\bAVCaptureDeviceInput\b|\bAVCaptureSession\b|\bAVCaptureDevice\.requestAccess\b|sourceType\s*=\s*\.camera\b/,
    maybe: /\bAVCaptureDevice\b/,
    deps: [
      "expo-camera",
      "react-native-vision-camera",
      "react-native-camera",
      "react-native-image-picker",
      "@capacitor/camera",
      "camera",
      "image_picker",
      "mobile_scanner",
    ],
  },
  {
    what: "microphone",
    keys: ["NSMicrophoneUsageDescription"],
    code: /\bAVAudioRecorder\b|requestRecordPermission/,
    deps: [
      "react-native-audio-recorder-player",
      "@react-native-voice/voice",
      "record",
      "flutter_sound",
      "speech_to_text",
    ],
  },
  {
    what: "photo library",
    keys: ["NSPhotoLibraryUsageDescription", "NSPhotoLibraryAddUsageDescription"],
    code: /\bPHPhotoLibrary\b|\bPHAsset\b/,
    deps: [
      "expo-media-library",
      "react-native-image-picker",
      "@react-native-camera-roll/camera-roll",
      "@capacitor/camera",
      "image_picker",
      "photo_manager",
    ],
  },
  {
    what: "location",
    keys: ["NSLocationWhenInUseUsageDescription", "NSLocationAlwaysAndWhenInUseUsageDescription"],
    code: /requestWhenInUseAuthorization|requestAlwaysAuthorization|startUpdatingLocation/,
    deps: [
      "expo-location",
      "react-native-geolocation-service",
      "@react-native-community/geolocation",
      "@capacitor/geolocation",
      "geolocator",
      "location",
    ],
  },
  {
    what: "location in the background",
    keys: ["NSLocationAlwaysAndWhenInUseUsageDescription"],
    code: /requestAlwaysAuthorization/,
    deps: [],
  },
  {
    what: "contacts",
    keys: ["NSContactsUsageDescription"],
    code: /\bCNContactStore\b/,
    deps: [
      "expo-contacts",
      "react-native-contacts",
      "@capacitor-community/contacts",
      "contacts_service",
      "flutter_contacts",
    ],
  },
  {
    what: "Face ID",
    keys: ["NSFaceIDUsageDescription"],
    code: /deviceOwnerAuthenticationWithBiometrics/,
    maybe: /\bLAContext\b/,
    deps: [
      "expo-local-authentication",
      "react-native-biometrics",
      "react-native-touch-id",
      "local_auth",
    ],
  },
  {
    what: "tracking permission",
    keys: ["NSUserTrackingUsageDescription"],
    code: /\bATTrackingManager\b/,
    deps: [
      "expo-tracking-transparency",
      "react-native-tracking-transparency",
      "app_tracking_transparency",
    ],
  },
  {
    what: "Bluetooth",
    keys: ["NSBluetoothAlwaysUsageDescription"],
    code: /\bCBCentralManager\b|\bCBPeripheralManager\b/,
    deps: ["react-native-ble-plx", "react-native-ble-manager", "flutter_blue_plus"],
  },
  {
    what: "calendars or reminders",
    keys: [
      "NSCalendarsFullAccessUsageDescription",
      "NSCalendarsWriteOnlyAccessUsageDescription",
      "NSCalendarsUsageDescription",
      "NSRemindersFullAccessUsageDescription",
      "NSRemindersUsageDescription",
    ],
    code: /requestFullAccessTo(?:Events|Reminders)|requestWriteOnlyAccessToEvents|requestAccess\s*\(\s*to:\s*\.(?:event|reminder)\b|requestAccessToEntityType/,
    maybe: /\bEKEventStore\b/,
    deps: ["expo-calendar", "react-native-calendar-events", "device_calendar"],
  },
  {
    what: "speech recognition",
    keys: ["NSSpeechRecognitionUsageDescription"],
    code: /\bSFSpeechRecognizer\b/,
    deps: ["@react-native-voice/voice", "speech_to_text"],
  },
  {
    what: "motion and fitness",
    keys: ["NSMotionUsageDescription"],
    code: /\bCMMotionActivityManager\b|\bCMPedometer\b/,
    deps: ["pedometer"],
  },
  {
    what: "Health data",
    keys: ["NSHealthShareUsageDescription", "NSHealthUpdateUsageDescription"],
    code: /\bHKHealthStore\b/,
    deps: ["react-native-health", "health"],
  },
];

/** Third-party login SDKs, and evidence of Sign in with Apple, for guideline 4.8. */
export const THIRD_PARTY_LOGIN = {
  code: /\bGIDSignIn\b|\bFBSDKLoginKit\b|\bLoginManager\(\)\.logIn|\bimport FacebookLogin\b/,
  deps: [
    "@react-native-google-signin/google-signin",
    "react-native-fbsdk-next",
    "@codetrix-studio/capacitor-google-auth",
    "google_sign_in",
    "flutter_facebook_auth",
  ],
};
export const APPLE_LOGIN = {
  code: /\bASAuthorizationAppleIDProvider\b|com\.apple\.developer\.applesignin/,
  deps: [
    "expo-apple-authentication",
    "@invertase/react-native-apple-authentication",
    "@capacitor-community/apple-sign-in",
    "sign_in_with_apple",
  ],
};
export const PAYMENT_SDKS = {
  code: /\bimport Stripe\w*\b|\bimport Braintree\w*\b|\bPayPalCheckout\b/,
  deps: [
    "@stripe/stripe-react-native",
    "react-native-paypal",
    "react-native-braintree-dropin-ui",
    "flutter_stripe",
    "flutter_paypal",
  ],
};

/**
 * In-App Purchase use, restore paths and purchase types for ios.restore-purchases. API names read
 * 2026-11-30 from: Apple StoreKit docs (AppStore.sync(), Transaction.currentEntitlements,
 * SKPaymentQueue.restoreCompletedTransactions(), via developer.apple.com/tutorials/data/documentation/storekit/...);
 * RevenueCat https://www.revenuecat.com/docs/getting-started/restoring-purchases (restorePurchases on
 * iOS, React Native, Flutter, Capacitor, Cordova); react-native-iap
 * https://hyochan.github.io/react-native-iap/docs/api/methods/core-methods (getAvailablePurchases:
 * "Restore non-consumables and subscriptions") and its useIAP hook (restorePurchases); Flutter
 * https://pub.dev/packages/in_app_purchase (restorePurchases, buyConsumable, buyNonConsumable);
 * cordova-plugin-purchase CdvPurchase.Store.restorePurchases. Not confirmed on a page, so only
 * matched by package name and never as a restore call: expo-iap (assumed to follow react-native-iap),
 * expo-in-app-purchases, the capacitor-community plugin.
 */
export const IAP_USE = {
  // StoreKit 2 and 1 purchase calls, and RevenueCat's iOS SDK. `import StoreKit` alone is not use:
  // it also serves review prompts.
  native: /\bProduct\.products\s*\(|\bSKPaymentQueue\b|\bSKProductsRequest\b|\bimport RevenueCat\b/,
  cross:
    /['"](?:react-native-iap|expo-iap|expo-in-app-purchases|react-native-purchases|@revenuecat\/purchases-capacitor|cordova-plugin-purchase)['"]|package:(?:in_app_purchase|purchases_flutter)\/|\bCdvPurchase\b/,
  deps: [
    "react-native-iap",
    "expo-iap",
    "expo-in-app-purchases",
    "react-native-purchases",
    "purchases_flutter",
    "in_app_purchase",
    "@revenuecat/purchases-capacitor",
    "cordova-plugin-purchase",
  ],
};
export const RESTORE_PATH =
  /\bAppStore\.sync\s*\(|\bTransaction\.currentEntitlements\b|\brestoreCompletedTransactions\b|\brestorePurchases\b|\brestoreTransactions\b|\bgetAvailablePurchases\b/;
// Hand-set marker lists. Purchase types, to tell consumables-only apps (nothing to restore) from the rest. RevenueCat is
// entitlement-based, so it never counts as consumables-only.
export const IAP_CONSUMABLE = /\.consumable\b|\bbuyConsumable\s*\(|\bisConsumable\s*:\s*true/;
export const IAP_RESTORABLE =
  /\.nonConsumable\b|\.autoRenewable\b|\.nonRenewing\b|\bbuyNonConsumable\s*\(|\btype\s*:\s*['"]subs['"]|\bgetSubscriptions\b|\bsubscriptionStatus\b|\bRevenueCat\b|\bpurchases_flutter\b|react-native-purchases|purchases-capacitor|\bgetOfferings\b/;

/** Android permissions that Play restricts, by rule. */
export const ANDROID_RESTRICTED = {
  "android.query-all-packages": ["android.permission.QUERY_ALL_PACKAGES"],
  "android.background-location": ["android.permission.ACCESS_BACKGROUND_LOCATION"],
  "android.photo-video": [
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
  ],
  "android.sms-call-log": [
    "android.permission.READ_SMS",
    "android.permission.SEND_SMS",
    "android.permission.RECEIVE_SMS",
    "android.permission.RECEIVE_MMS",
    "android.permission.RECEIVE_WAP_PUSH",
    "android.permission.READ_CALL_LOG",
    "android.permission.WRITE_CALL_LOG",
    "android.permission.PROCESS_OUTGOING_CALLS",
  ],
  "android.manage-storage": ["android.permission.MANAGE_EXTERNAL_STORAGE"],
};
/** Permissions whose data belongs in the Data safety form. */
export const ANDROID_SENSITIVE = [
  "ACCESS_FINE_LOCATION",
  "ACCESS_COARSE_LOCATION",
  "ACCESS_BACKGROUND_LOCATION",
  "CAMERA",
  "RECORD_AUDIO",
  "READ_CONTACTS",
  "READ_CALENDAR",
  "READ_PHONE_STATE",
  "READ_PHONE_NUMBERS",
  "BODY_SENSORS",
  "ACTIVITY_RECOGNITION",
  "READ_MEDIA_IMAGES",
  "READ_MEDIA_VIDEO",
  "READ_MEDIA_AUDIO",
  "READ_SMS",
  "READ_CALL_LOG",
].map((p) => `android.permission.${p}`);

/** Google Play's minimum targetSdk for new apps and updates on phones and tablets. */
export const PLAY_MIN_TARGET_SDK = 36;
/** Lower minimums Google Play sets for other device types (same page). */
export const PLAY_MIN_BY_DEVICE = [
  { feature: "android.hardware.type.watch", name: "Wear OS", min: 35 },
  { feature: "android.hardware.type.automotive", name: "Android Automotive OS", min: 35 },
  { feature: "android.software.leanback", name: "Android TV", min: 34 },
];
