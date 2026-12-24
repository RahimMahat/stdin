import { blank, cmds, line, type Out } from '../render/ast'
import { contact } from './contact'
import type { Command, Ctx } from './types'

/**
 * `sudo hire rahim`.
 *
 * Hidden on the same terms as cmatrix: no page, absent from `help`, left in the
 * candidate list. The way in is the thing people type at any shell to see what
 * happens: every other `sudo` is refused, and the refusal names the one that
 * is allowed.
 *
 * The joke ends in the contact table because that is the only useful thing it
 * could end in, and it says that nothing was sent. A visitor who thinks a
 * command has emailed someone is a visitor who does not email.
 */
export const sudo: Command = {
  name: 'sudo',
  summary: 'for the one thing here that needs permission',
  usage: 'sudo hire rahim',
  hidden: true,
  page: false,
  run(ctx: Ctx): Out[] {
    const p = ctx.data.profile
    const want = ctx.args.join(' ').toLowerCase()

    if (want === `hire ${p.handle}` || want === `hire ${p.name.toLowerCase()}`) {
      return [
        line('[sudo] password for recruiter: ********', 'dim'),
        line('permission granted.', 'ok'),
        blank(),
        line(`${p.role}, ${p.years}, ${p.availability}. one step left, and it is yours:`),
        blank(),
        ...contact.run(ctx),
        line('nothing was sent. the command is a joke; the address is not.', 'dim'),
      ]
    }

    return [
      line('visitor is not in the sudoers file. this incident will be reported.', 'fail'),
      line('to nobody. there is no server. one command is allowed, though:', 'dim'),
      cmds([{ name: `sudo hire ${p.handle}` }]),
    ]
  },
}
