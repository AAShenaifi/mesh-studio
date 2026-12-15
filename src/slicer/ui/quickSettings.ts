/** Friendly setting groups shown as tabs (every other setting is in "All settings"). */
export interface QuickTab {
  id: string;
  label: string;
  /** Ico name. */
  icon: string;
  keys: string[];
}

export const QUICK_TABS: QuickTab[] = [
  {
    id: 'quality',
    label: 'Quality',
    icon: 'layers',
    keys: ['layer_height', 'layer_height_0', 'line_width', 'wall_line_width_0', 'adaptive_layer_height_enabled', 'z_seam_type', 'z_seam_corner', 'ironing_enabled', 'ironing_only_highest_layer', 'magic_fuzzy_skin_enabled', 'magic_fuzzy_skin_thickness', 'meshfix_maximum_resolution'],
  },
  {
    id: 'strength',
    label: 'Strength',
    icon: 'shield',
    keys: ['wall_line_count', 'top_layers', 'bottom_layers', 'infill_sparse_density', 'infill_pattern', 'infill_wall_line_count', 'gradual_infill_steps', 'infill_sparse_thickness', 'alternate_extra_perimeter', 'fill_outline_gaps', 'top_bottom_pattern', 'roofing_layer_count'],
  },
  {
    id: 'speed',
    label: 'Speed',
    icon: 'speed',
    keys: ['speed_print', 'speed_wall_0', 'speed_wall_x', 'speed_infill', 'speed_topbottom', 'speed_support', 'speed_travel', 'speed_layer_0', 'acceleration_enabled', 'acceleration_print', 'acceleration_wall_0', 'acceleration_travel', 'jerk_enabled'],
  },
  {
    id: 'support',
    label: 'Support',
    icon: 'support',
    keys: ['support_enable', 'support_structure', 'support_type', 'support_angle', 'support_pattern', 'support_infill_rate', 'support_z_distance', 'support_xy_distance', 'support_interface_enable', 'support_roof_enable', 'support_bottom_enable', 'support_brim_enable', 'support_tree_angle', 'support_tree_branch_diameter', 'support_extruder_nr'],
  },
  {
    id: 'adhesion',
    label: 'Adhesion',
    icon: 'brim',
    keys: ['adhesion_type', 'skirt_line_count', 'skirt_gap', 'brim_width', 'brim_line_count', 'brim_outside_only', 'raft_margin', 'raft_airgap', 'adhesion_extruder_nr'],
  },
  {
    id: 'cooling',
    label: 'Cooling',
    icon: 'fan',
    keys: ['cool_fan_enabled', 'cool_fan_speed_min', 'cool_fan_speed_max', 'cool_fan_full_at_height', 'cool_min_layer_time', 'cool_min_speed', 'cool_lift_head', 'build_volume_temperature'],
  },
  {
    id: 'travel',
    label: 'Retraction',
    icon: 'retract',
    keys: ['retraction_enable', 'retraction_amount', 'retraction_speed', 'retraction_hop_enabled', 'retraction_hop', 'retraction_combing', 'retraction_combing_max_distance', 'travel_avoid_other_parts', 'retraction_min_travel', 'wipe_retraction_enable', 'wipe_retraction_amount', 'wipe_retraction_speed', 'wall_0_wipe_dist', 'coasting_enable', 'coasting_volume', 'coasting_min_volume', 'coasting_speed'],
  },
  {
    id: 'multi',
    label: 'Multi-material',
    icon: 'palette',
    keys: ['prime_tower_enable', 'prime_tower_size', 'prime_tower_min_volume', 'prime_tower_position_x', 'prime_tower_position_y', 'prime_tower_brim_enable', 'ooze_shield_enabled', 'switch_extruder_retraction_amount', 'support_extruder_nr', 'adhesion_extruder_nr'],
  },
  {
    id: 'special',
    label: 'Special',
    icon: 'sparkle',
    keys: ['magic_spiralize', 'smooth_spiralized_contours', 'print_sequence', 'magic_mesh_surface_mode', 'infill_before_walls', 'material_flow', 'bridge_settings_enabled', 'conical_overhang_enabled', 'make_overhang_printable', 'draft_shield_enabled', 'wall_0_wipe_dist'],
  },
];
