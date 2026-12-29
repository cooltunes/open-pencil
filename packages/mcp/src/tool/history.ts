import * as v from 'valibot'

import { automationTargetSchema } from '#mcp/tool/rpc'

const targetOnlySchema = v.strictObject({ ...automationTargetSchema })

/** The input of each history tool, which the app answers under the tool's own name. */
export const historyInputs = {
  checkpoint: targetOnlySchema,
  undo: v.strictObject({
    ...automationTargetSchema,
    to: v.optional(
      v.pipe(v.string(), v.description('A checkpoint: undoes every change made since it'))
    )
  }),
  redo: targetOnlySchema
}
