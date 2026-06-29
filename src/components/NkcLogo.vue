<script setup lang="ts">
type Variant = 'default' | 'donker' | 'kort' | 'lang' | 'lang-donker';

const props = withDefaults(defineProps<{
  variant?: Variant;
  height?: number;
  alt?: string;
}>(), {
  variant: 'donker',
  height: 28,
  alt: 'NederlandsKennisCentrum',
});

const fileMap: Record<Variant, string> = {
  'default':     '/assets/logos/NKC__Logo.svg',
  'donker':      '/assets/logos/NKC__Logo_Donker.svg',
  'kort':        '/assets/logos/NKC__Logo_Kort.svg',
  'lang':        '/assets/logos/NKC__Logo_Lang.svg',
  'lang-donker': '/assets/logos/NKC__Logo_Lang_Donker.svg',
};
</script>

<template>
  <img
    :src="fileMap[props.variant]"
    :alt="props.alt"
    :style="{ height: props.height + 'px', display: 'block', width: 'auto' }"
  />
</template>
