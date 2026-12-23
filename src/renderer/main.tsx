import '@fontsource-variable/mona-sans/wdth.css'
import './styles.css'
import { render } from 'preact'
import { App } from './app'
import { boot } from './store'

render(<App />, document.querySelector('#app')!)
void boot()
