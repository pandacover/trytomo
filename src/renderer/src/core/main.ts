import '@fontsource-variable/inter/opsz.css'
import './orb.css'
import { mount } from 'svelte'
import Orb from './Orb.svelte'

mount(Orb, { target: document.getElementById('app')!, props: { core: window.api.core! } })
