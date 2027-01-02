/**
 * Which builds of OUR NVDA's add-on this release takes (A11-1060). A deploy asks this before a capture would, through
 * `own-nvda-build.ts`, because a build the worker refuses shows only at the first capture that asks for our NVDA.
 *
 * A NEW NEED in `session.ts` is added to `NEEDS`, and a NEW BUILD that goes on a box to `BUILDS`, oldest first.
 * The add-on cannot be asked which build it is: `manifest.ini` reads the same in refused and accepted builds. So a build
 * is named by the fingerprint of its add-on's files (`fingerprintOf`), taken from its run's `*.files.sha256`.
 */

/** What an add-on must say: `strings` on speech, `mode` on events, and the other five in its `hello`. */
export const NEEDS = ["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"] as const;

export type Need = (typeof NEEDS)[number];

export interface AddonBuild {
  /** The run of `a11ign/nvda-speech-stream` that made it. */
  run: number;
  commit: string;
  fingerprint: string;
  says: readonly Need[];
}

/** The builds that have been on boxes. What each says is read from the add-on's source at its commit. */
export const BUILDS: readonly AddonBuild[] = [
  { run: 51164134896, commit: "562b2a9e", fingerprint: "a981affc3594b311c6af77537a8c1a73f25103335a6436ca40b3c5c6b5f2d444", says: ["strings"] },
  { run: 51221135139, commit: "3611bdd2", fingerprint: "9ae5baa47b790054f7d8f6920a2a13edbd275377bfa0298f2a011e145b8a1fbb", says: ["strings", "mode"] },
  { run: 51751867381, commit: "e364b98d", fingerprint: "a4b91c6de785be3121e95e625e96b7b26ee969d4d74c149eb1b5f8eef96eaaf6", says: ["strings", "mode"] },
  { run: 51789975068, commit: "3b76e11d", fingerprint: "6fecb59d9a6d3557e2ab5fbf661eeec1b8953053cdf59261ace2a2e046e85f5c", says: ["strings", "mode"] },
  { run: 51822856618, commit: "83d28a60", fingerprint: "204b782e22358a17aec32c2277f54d4370e38722cb86577a1c0671d8cceb0ebc", says: ["strings", "mode", "bufferChanges"] },
  { run: 51824972782, commit: "4649a092", fingerprint: "895b3202d3c46fd71af6adff4620bf6c8de9373a28b37a8c43c564e96529e6b0", says: ["strings", "mode", "bufferChanges"] },
  { run: 51856297007, commit: "51651825", fingerprint: "a45fd00435f8e468db2f24e192586fc9f893a6c74d38e606192dddd2577fa58d", says: ["strings", "mode", "bufferChanges", "focusCommand"] },
  { run: 52179708849, commit: "7aa12806", fingerprint: "932666c8c8695913e1f42b77d6a64c8e0cad3d0eaf00b1533337e0248d20a24b", says: ["strings", "mode", "bufferChanges", "focusCommand", "documentApi"] },
  { run: 52270420110, commit: "b7a64c71", fingerprint: "591e8fe082ed6bfb65cecca298522b6399bf3b9fda6d8006c0d5bc27c077bfc1", says: ["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech"] },
  { run: 52333225670, commit: "ff2fd97a", fingerprint: "713eb3b355fdbde94576092d5509e683d0505c143eef6b670d5dafbd84cc1589", says: ["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"] },
  { run: 52580393905, commit: "32c2ed92", fingerprint: "2e0510018adc3c9d29cc712a553f099d3fb26065f9be649ce7cb1267d3703190", says: ["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"] },
  { run: 52845626691, commit: "ccba0b1c", fingerprint: "aed322329624cfc6ce2282e522c01dacde7044c4ad12e702e4d5c81f1751ed50", says: ["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"] },
  { run: 53_285_203_757, commit: "dcd02f71", fingerprint: "70157ae7cd82773e9973c12ed9d5f0da272aed2542f69d8757ff639011443205", says: ["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"] },
];

export const lackedBy = (build: AddonBuild): Need[] => NEEDS.filter((need) => !build.says.includes(need));
