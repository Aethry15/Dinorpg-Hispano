<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/components/dinoz/SkillTree.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors from 2026-05-27 through 2026-06-07.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Tippy } from "vue-tippy";

import {
  ElementNames,
  ElementType,
} from "@dinorpg/core/models/enums/ElementType.js";
import { SkillTreeType } from "@dinorpg/core/models/enums/SkillTreeType.js";
import type { SkillDetails } from "@dinorpg/core/models/skills/skillDetails.js";
import { Skill, skillList } from "@dinorpg/core/models/skills/skillList.js";

import SkillTooltip from "../dinoz/SkillTooltip.vue";
import { userStore } from "../../store/userStore";
import { getImgURL } from "../../utils/getImgURL";

type DinozSkillLike = {
  skillId: number;
};

type DisplayedSkill = SkillDetails & {
  rowspan: number;
  discovered: boolean;
  learned: boolean;
};

type Tree = DisplayedSkill[][];

const props = withDefaults(
  defineProps<{
    type: ElementType;
    treeType?: SkillTreeType;
    dinozSkills?: DinozSkillLike[];
  }>(),
  {
    treeType: SkillTreeType.VANILLA,
    dinozSkills: () => [],
  },
);

const uStore = userStore();

const tree = ref<Tree>([]);
const maxLevel = ref(1);

const elementName = computed(() => ElementNames[props.type]);

const isDiscovered = (skillId: Skill) =>
  uStore.discoveredSkills.includes(skillId);

const isLearned = (skillId: Skill) =>
  props.dinozSkills.some((skill) => skill.skillId === skillId);

const getChildren = (skillId: Skill) =>
  Object.values(skillList).filter(
    (skill) =>
      !skill.isSphereSkill &&
      skill.tree === props.treeType &&
      skill.unlockedFrom?.length === 1 &&
      skill.unlockedFrom.includes(skillId),
  );

const buildTree = (row: number, column: number, parents: DisplayedSkill[]) => {
  const skill = parents[parents.length - 1];
  const children = getChildren(skill.id);

  let rowspan = 0;

  children.forEach((child, index) => {
    let targetRow = row + index;

    while (tree.value[targetRow]?.length > column + 1) {
      targetRow++;
    }

    if (!tree.value[targetRow]) {
      tree.value[targetRow] = [];
    }

    const childSkill: DisplayedSkill = {
      ...child,
      rowspan: 1,
      discovered: isDiscovered(child.id),
      learned: isLearned(child.id),
    };

    tree.value[targetRow][column + 1] = childSkill;

    if (maxLevel.value < column + 2) {
      maxLevel.value = column + 2;
    }

    if (childSkill.discovered) {
      buildTree(targetRow, column + 1, [...parents, childSkill]);
    }

    rowspan += childSkill.rowspan;
  });

  if (rowspan > 1) {
    skill.rowspan = rowspan;
  }
};

const init = () => {
  tree.value = [];
  maxLevel.value = 1;

  const baseSkills = Object.values(skillList).filter(
    (skill) =>
      skill.tree === props.treeType &&
      !skill.isSphereSkill &&
      skill.element.includes(props.type) &&
      !skill.unlockedFrom?.length,
  );

  baseSkills.forEach((skill) => {
    const displayedSkill: DisplayedSkill = {
      ...skill,
      rowspan: 1,
      discovered: isDiscovered(skill.id),
      learned: isLearned(skill.id),
    };

    tree.value.push([displayedSkill]);

    if (displayedSkill.discovered) {
      buildTree(tree.value.length - 1, 0, [displayedSkill]);
    }
  });

  tree.value = tree.value.map((row) => row.filter(Boolean));
};

watch(
  () => [
    uStore.discoveredSkills,
    props.type,
    props.treeType,
    props.dinozSkills,
  ],
  init,
  {
    deep: true,
    immediate: true,
  },
);
</script>

<template>
  <section
    :class="`skill-tree-wrapper element-${props.type}`"
    :aria-label="$t(`element.${elementName}`).replaceAll('**', '')"
  >
    <p class="element">
      <img :src="getImgURL('elements', `elem_${elementName}`)" alt="" />
      {{ $t(`element.${elementName}`).replaceAll("**", "") }}
    </p>
    <div class="tree-scroll" tabindex="0">
      <table>
        <thead>
          <tr>
            <th v-for="i in maxLevel" :key="i" scope="col">
              {{ $t("skillTrees.level", { level: i }) }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rowIndex) in tree" :key="rowIndex">
            <td
              v-for="skill in row"
              :key="skill.id"
              :rowspan="skill.rowspan || 1"
              :class="{
                learned: skill.discovered && skill.learned,
                base: !skill.unlockedFrom?.length,
                fork: skill.rowspan > 1,
                unknown: !skill.discovered,
              }"
            >
              <SkillTooltip v-if="skill.discovered" :skill="skill.id">
                {{ $t(`skill.name.${skill.name}`) }}
              </SkillTooltip>
              <Tippy v-else theme="normal">
                ???
                <template #content>
                  <h1 v-html="$t('skill.unknown')" />
                  <p v-html="$t('skill.unknownDesc')" />
                </template>
              </Tippy>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style lang="scss" scoped>
.skill-tree-wrapper {
  --accent: #8e4b3b;
  --branch: #916746;
  width: min(100%, 720px);
  min-width: 0;
  box-sizing: border-box;
  margin: 8px auto;
  padding: 0 8px 7px;
  border: 1px solid #a77a4f;
  border-radius: 4px;
  background: #f4d6a8;
  color: #51311f;
}
.element-2 {
  --accent: #79583c;
}
.element-3 {
  --accent: #426477;
}
.element-4 {
  --accent: #796132;
}
.element-5 {
  --accent: #4e6a68;
}
.element {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: 0 -8px 4px;
  padding: 4px 8px;
  background: var(--accent);
  color: #fff0cb;
  font-size: 13px;
  font-weight: bold;
}
.element img {
  width: 16px;
  height: 16px;
  object-fit: contain;
}
.tree-scroll {
  max-width: 100%;
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 12px 6px;
}
th,
td {
  padding: 4px;
  text-align: center;
  font-size: 12px;
  line-height: 1.2;
}
th {
  background: #75462f;
  color: #fff0cb;
  font-weight: bold;
}
td {
  min-width: 84px;
  position: relative;
  border: 1px solid #b1875d;
  border-radius: 3px;
  background: #f9e3be;
  font-weight: bold;
  overflow-wrap: anywhere;
}
td.learned {
  border-color: #696747;
  background: #e3dfad;
}
td.unknown {
  border-style: dashed;
  background: #eed6b4;
  color: #715640;
}
td:not(.base)::before {
  content: "";
  position: absolute;
  left: -13px;
  top: 50%;
  width: 12px;
  border-top: 1px solid var(--branch);
}
td.fork::after {
  content: "";
  position: absolute;
  right: -5px;
  top: 14px;
  bottom: 14px;
  border-right: 1px solid var(--branch);
  pointer-events: none;
}
</style>
