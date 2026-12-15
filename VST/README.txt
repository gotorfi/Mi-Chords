Native VST and VST3 binaries cannot be loaded or executed by a normal browser page.
The current Mi-Chords web app uses its own Web Audio effect modules, stored in each
song's track data. Do not copy commercial VST/VST3 binaries into the public frontend
repository: the browser cannot execute them, and plugin licenses may prohibit
redistribution.

A true VST/VST3 integration requires a separate native plugin-host application
running on the customer's computer, connected to the web editor through a secure
local bridge. That is a separate application component, not a static Pages asset.
