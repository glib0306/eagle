'use strict';
// The roles each user holds: given to the user, or through a user group the user is a member of.
// Used in place of user_roles wherever a user's roles decide what they may do: FROM ${EFFECTIVE_ROLES} ur.
const EFFECTIVE_ROLES = '(SELECT user_id, role_id FROM user_roles UNION SELECT gm.user_id, gr.role_id FROM user_group_members gm ' +
  'JOIN user_group_roles gr ON gr.group_id = gm.group_id)';
module.exports = { EFFECTIVE_ROLES };
