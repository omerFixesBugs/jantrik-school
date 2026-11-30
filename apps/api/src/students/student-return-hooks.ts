import { Injectable } from '@nestjs/common';

/** Called in the return's own transaction with the student who came back. */
export type StudentReturnHook = (studentId: string) => Promise<void>;

/**
 * What other modules do when a leaver comes back (P5-J), registered once at start like
 * `FeeOnlineHooks`: the students module imports nothing from them (modules talk through service
 * interfaces). Sprint 1 P9b: the documents module revokes the student's live transfer
 * certificate (review round 1 of #57, item 4), so a TC of an earlier leaving never becomes valid
 * again when the student leaves a second time. Each hook runs in the return's transaction: if one
 * fails, the return fails with it.
 */
@Injectable()
export class StudentReturnHooks {
  private readonly hooks: StudentReturnHook[] = [];

  register(hook: StudentReturnHook): void {
    this.hooks.push(hook);
  }

  async returned(studentId: string): Promise<void> {
    for (const hook of this.hooks) await hook(studentId);
  }
}
